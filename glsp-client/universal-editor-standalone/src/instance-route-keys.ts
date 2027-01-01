import { DeleteKeyListener, DelKeyDeleteTool } from '@eclipse-glsp/client';
import { DeleteElementOperation } from '@eclipse-glsp/protocol';
import { Action, EdgeRouterRegistry, GModelElement, MousePositionTracker, Point } from '@eclipse-glsp/sprotty';
import { inject, injectable } from 'inversify';
import { changeInstanceBends, getRouteCorners } from './instance-edge-routing';
import type { EcoreInstanceEdge } from './metamodel-diagram-module';

const EDGE = '[data-route-edge-id]';
const EPSILON = 1e-6;

@injectable()
export class InstanceRouteKeys extends DeleteKeyListener {
    @inject(EdgeRouterRegistry) protected router: EdgeRouterRegistry;
    @inject(MousePositionTracker) protected pointer: MousePositionTracker;

    private lineSelection?: { element: Element; point: Point };
    private pendingFocus?: { edgeId: string; index: number; point: Point };

    focusLine(event: MouseEvent): void {
        if (!(event.currentTarget instanceof SVGElement) || !(event.target instanceof Element) ||
            !event.target.matches('[data-route-line]')) return;
        const group = event.currentTarget as SVGGElement;
        const inverse = group.getScreenCTM()?.inverse();
        if (!inverse) return;
        const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(inverse);
        this.lineSelection = { element: group, point: { x: point.x, y: point.y } };
        group.focus({ preventScroll: true });
    }

    focusNewBreak(element: SVGElement, edgeId: string, index: number, point: Point): void {
        const focus = this.pendingFocus;
        if (focus?.edgeId === edgeId && focus.index === index &&
            Point.euclideanDistance(focus.point, point) < EPSILON) {
            this.pendingFocus = undefined;
            element.focus({ preventScroll: true });
        }
    }

    override keyDown(root: GModelElement, event: KeyboardEvent): Action[] {
        const { key } = event;
        const target = event.target instanceof Element ? event.target : undefined;
        if (event.isComposing || target?.closest('input, textarea, select, [contenteditable="true"]')) return [];
        if (key !== 'Enter' && key !== 'Delete' && key !== 'Backspace') return super.keyDown(root, event);

        const focusedEdge = target?.closest(EDGE);
        const focusedId = focusedEdge?.getAttribute('data-route-edge-id');
        const selected = [...root.index.all()].filter((element): element is EcoreInstanceEdge =>
            element.type === 'edge:instance' && (element as EcoreInstanceEdge).selected);
        const focused = focusedId ? root.index.getById(focusedId) : undefined;
        const edge = focused?.type === 'edge:instance' ? focused as EcoreInstanceEdge : selected.length === 1 ? selected[0] : undefined;
        const position = this.getPosition(target, focusedEdge);
        const zoom = Math.max(0.01, Number((root.root as { zoom?: number }).zoom) || 1);
        const radius = 8 / zoom;

        if (edge && !event.repeat && !event.altKey && !event.ctrlKey && !event.metaKey && edge.previewBends === undefined) {
            const breakValue = focusedEdge && target?.closest('[data-route-break]')?.getAttribute('data-route-break');
            const breakIndex = breakValue == null ? -1 : Number(breakValue);
            if (key === 'Enter') {
                if (breakIndex < 0 && position) {
                    return this.insertBreak(edge, position, radius);
                }
                return [];
            }

            const index = breakIndex >= 0 ? breakIndex : this.nearbyBreak(edge, position, radius);
            if (index >= 0 && index < edge.routingPoints.length) {
                event.preventDefault();
                return [changeInstanceBends(edge.id, edge.routingPoints.filter((_, position) => position !== index))];
            }
        }

        // A Delete intended for an arrow break should never remove the arrow itself,
        // including after focus falls back to the canvas during a redraw.
        if (key !== 'Enter') {
            if (focusedEdge) {
                event.preventDefault();
                return [];
            }
            if (selected.length > 0) event.preventDefault();
        }
        return super.keyDown(root, event).flatMap(action => {
            if (!DeleteElementOperation.is(action)) return [action];
            const ids = action.elementIds.filter(id => root.index.getById(id)?.type !== 'edge:instance');
            return ids.length ? [DeleteElementOperation.create(ids)] : [];
        });
    }

    private getPosition(target: Element | undefined, focusedEdge: Element | null | undefined): Point | undefined {
        const handle = focusedEdge && target?.closest('[data-route-segment]');
        if (handle) return { x: Number(handle.getAttribute('cx')), y: Number(handle.getAttribute('cy')) };
        if (focusedEdge && this.lineSelection?.element === focusedEdge) return this.lineSelection.point;
        return this.pointer.lastPositionOnDiagram;
    }

    private nearbyBreak(edge: EcoreInstanceEdge, position: Point | undefined, radius: number): number {
        if (!position) return -1;
        let closest = -1;
        edge.routingPoints.forEach((point, index) => {
            const distance = Point.euclideanDistance(point, position);
            if (distance <= radius) {
                closest = index;
                radius = distance;
            }
        });
        return closest;
    }

    private insertBreak(edge: EcoreInstanceEdge, position: Point, radius: number): Action[] {
        const points = getRouteCorners(this.router.route(edge));
        let insertion: { index: number; point: Point; atCorner: boolean } | undefined;
        for (let index = 0; index + 1 < points.length; index++) {
            const from = points[index];
            const to = points[index + 1];
            const direction = Point.subtract(to, from);
            const fraction = Math.max(0, Math.min(1, Point.dotProduct(Point.subtract(position, from), direction) /
                Point.dotProduct(direction, direction)));
            const point = Point.linear(from, to, fraction);
            const distance = Point.euclideanDistance(point, position);
            if (distance > radius) continue;
            radius = distance;

            const atStart = fraction < EPSILON;
            const atEnd = fraction > 1 - EPSILON;
            const corner = atStart ? index : atEnd ? index + 1 : -1;
            if (corner === 0 || corner === points.length - 1) {
                insertion = undefined;
            } else if (corner >= 0) {
                insertion = { index: corner - 1, point: points[corner], atCorner: true };
            } else {
                insertion = { index, point, atCorner: false };
            }
        }
        if (!insertion) return [];
        const { index, point, atCorner } = insertion;
        const bends = points.slice(1, -1);
        if (atCorner && bends[index].pointIndex !== undefined) return [];
        if (!atCorner) bends.splice(index, 0, point);
        this.pendingFocus = { edgeId: edge.id, index, point };
        return [changeInstanceBends(edge.id, bends)];
    }
}

@injectable()
export class InstanceRouteKeyTool extends DelKeyDeleteTool {
    @inject(InstanceRouteKeys) protected override deleteKeyListener: InstanceRouteKeys;
}
