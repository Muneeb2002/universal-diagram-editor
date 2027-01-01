import { FeedbackCommand } from '@eclipse-glsp/client';
import { ChangeRoutingPointsOperation } from '@eclipse-glsp/protocol';
import { Action, CommandExecutionContext, GModelRoot, IActionDispatcher, Point, TYPES } from '@eclipse-glsp/sprotty';
import { inject, injectable } from 'inversify';
import type { EcoreInstanceEdge } from './metamodel-diagram-module';

type Axis = 'x' | 'y';
type RoutePoint = Point & { pointIndex?: number };
const EPSILON = 1e-6;

export function getRouteCorners(points: readonly RoutePoint[]): RoutePoint[] {
    const corners: RoutePoint[] = [];
    for (const point of points) {
        const last = corners[corners.length - 1];
        if (last && Point.equals(last, point)) {
            if (point.pointIndex !== undefined) last.pointIndex = point.pointIndex;
            continue;
        }
        const previous = corners[corners.length - 2];
        if (previous && last && last.pointIndex === undefined) {
            const straight = (axis: Axis): boolean => {
                const cross = axis === 'x' ? 'y' : 'x';
                return Math.abs(previous[cross] - last[cross]) < EPSILON &&
                    Math.abs(last[cross] - point[cross]) < EPSILON &&
                    (last[axis] - previous[axis]) * (point[axis] - last[axis]) >= 0;
            };
            if (straight('x') || straight('y')) corners.pop();
        }
        corners.push({ x: point.x, y: point.y, pointIndex: point.pointIndex });
    }
    return corners;
}

export function getSegmentDragAxis(from: Point, to: Point): Axis | undefined {
    if (Math.abs(to.x - from.x) < EPSILON && Math.abs(to.y - from.y) >= EPSILON) return 'x';
    if (Math.abs(to.y - from.y) < EPSILON && Math.abs(to.x - from.x) >= EPSILON) return 'y';
    return undefined;
}

function moveSegment(points: readonly RoutePoint[], index: number, axis: Axis, delta: number): RoutePoint[] {
    const from = points[index];
    const to = points[index + 1];
    const before = points.slice(0, index);
    const after = points.slice(index + 2);
    const inset = Math.min(10 / Point.euclideanDistance(from, to), 1 / 3);
    const start = index === 0 ? Point.linear(from, to, inset) : from;
    const end = index === points.length - 2 ? Point.linear(to, from, inset) : to;
    if (index === 0) before.push(from, start);
    else if (getSegmentDragAxis(points[index - 1], from) === axis) before.push(from);
    if (index === points.length - 2) after.unshift(end, to);
    else if (getSegmentDragAxis(to, points[index + 2]) === axis) after.unshift(to);
    return getRouteCorners([
        ...before, { ...start, [axis]: start[axis] + delta }, { ...end, [axis]: end[axis] + delta }, ...after
    ]);
}

export function changeInstanceBends(edgeId: string, bends: readonly Point[]): ChangeRoutingPointsOperation {
    return ChangeRoutingPointsOperation.create([
        { elementId: edgeId, newRoutingPoints: bends.map(({ x, y }) => ({ x, y })) }
    ]);
}

interface PreviewInstanceRouteAction extends Action {
    edgeId: string;
    bends?: Point[];
}

@injectable()
export class PreviewInstanceRouteCommand extends FeedbackCommand {
    static readonly KIND = 'previewInstanceRoute';

    @inject(TYPES.Action) protected action: PreviewInstanceRouteAction;

    execute(context: CommandExecutionContext): GModelRoot {
        const edge = context.root.index.getById(this.action.edgeId) as EcoreInstanceEdge | undefined;
        if (edge?.type === 'edge:instance') edge.previewBends = this.action.bends;
        return context.root;
    }
}

export function dragInstanceRoute(
    event: PointerEvent, edge: EcoreInstanceEdge, points: readonly RoutePoint[], index: number, axis: Axis, dispatcher: IActionDispatcher
): void {
    if (event.button !== 0 || !event.isPrimary || !(event.target instanceof SVGElement)) return;
    const svg = event.target.ownerSVGElement;
    const viewport = svg?.querySelector<SVGGElement>(':scope > g');
    const matrix = viewport?.getScreenCTM()?.inverse();
    if (!svg || !matrix) return;

    event.preventDefault();
    event.stopPropagation();
    const position = (pointer: PointerEvent): number => new DOMPoint(pointer.clientX, pointer.clientY).matrixTransform(matrix)[axis];
    const origin = position(event);
    const pointerId = event.pointerId;
    const listeners = new AbortController();
    const { signal } = listeners;
    const preview = (bends?: Point[]): Promise<void> => dispatcher.dispatch({
        kind: PreviewInstanceRouteCommand.KIND, edgeId: edge.id, bends
    } as PreviewInstanceRouteAction);
    let delta = 0;
    let lastPreview: number | undefined;
    let frame: number | undefined;
    let updating = false;
    const bends = (): Point[] | undefined => Math.abs(delta) > EPSILON
        ? moveSegment(points, index, axis, delta).slice(1, -1) : undefined;

    const schedule = (): void => {
        if (signal.aborted || updating || frame !== undefined || delta === lastPreview) return;
        frame = requestAnimationFrame(() => {
            frame = undefined;
            updating = true;
            lastPreview = delta;
            void preview(bends()).then(() => {
                updating = false;
                schedule();
            }, () => finish(false));
        });
    };

    const finish = (commit: boolean): void => {
        if (signal.aborted) return;
        listeners.abort();
        if (frame !== undefined) cancelAnimationFrame(frame);
        if (svg.hasPointerCapture(pointerId)) svg.releasePointerCapture(pointerId);
        const result = commit ? bends() : undefined;
        if (result) {
            void preview(result).then(() => dispatcher.dispatch(changeInstanceBends(edge.id, result)))
                .catch(() => preview().catch(() => undefined));
        } else {
            void preview().catch(() => undefined);
        }
    };

    svg.setPointerCapture(pointerId);
    svg.addEventListener('pointermove', pointer => {
        if (pointer.pointerId !== pointerId) return;
        pointer.stopPropagation();
        if (!(pointer.buttons & 1)) {
            finish(false);
            return;
        }
        delta = position(pointer) - origin;
        schedule();
    }, { signal });
    svg.addEventListener('pointerup', pointer => {
        if (pointer.pointerId !== pointerId) return;
        pointer.stopPropagation();
        delta = position(pointer) - origin;
        finish(true);
    }, { signal });
    svg.addEventListener('lostpointercapture', () => finish(false), { signal });
    svg.addEventListener('pointercancel', () => finish(false), { signal });
    window.addEventListener('blur', () => finish(false), { signal });
    document.addEventListener('keydown', key => {
        if (key.key !== 'Escape') return;
        key.preventDefault();
        key.stopPropagation();
        finish(false);
    }, { capture: true, signal });
}
