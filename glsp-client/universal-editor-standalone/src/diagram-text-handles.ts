import { Bounds, Disposable, IActionDispatcher, Point } from '@eclipse-glsp/sprotty';
import { DiagramTextStyle } from './diagram-text-label-view';
import { previewDiagramTextStyle, SelectedDiagramText, setDiagramTextStyle } from './diagram-text-style-actions';

interface HandleDrag {
    pointerId: number;
    handle: SVGCircleElement;
    origin: SelectedDiagramText;
    center: Point;
    start: Point;
    bounds: Bounds;
    centered: boolean;
    anchor: Point;
    latest: DiagramTextStyle;
}

function getTextAnchor(bounds: Bounds, centered: boolean, rotation: number, scale = 1): Point {
    const matrix = new DOMMatrix().rotate(rotation).scale(scale);
    const { x, y, width, height } = bounds;
    if (centered) return new DOMPoint(x + width / 2, y + height / 2).matrixTransform(matrix);
    const corners = [
        new DOMPoint(x, y), new DOMPoint(x + width, y),
        new DOMPoint(x, y + height), new DOMPoint(x + width, y + height)
    ].map(point => point.matrixTransform(matrix));
    return { x: Math.min(...corners.map(point => point.x)), y: Math.min(...corners.map(point => point.y)) };
}

export class DiagramTextHandles implements Disposable {
    private readonly overlay = document.querySelector<SVGSVGElement>('#diagram-text-handles')!;
    private readonly group = this.overlay.querySelector<SVGGElement>('g')!;
    private readonly outline = this.group.querySelector<SVGPolygonElement>('polygon')!;
    private readonly stem = this.group.querySelector<SVGLineElement>('line')!;
    private readonly handles = Array.from(this.group.querySelectorAll<SVGCircleElement>('circle'));
    private readonly events = new AbortController();
    private readonly mutationObserver = new MutationObserver(() => this.scheduleRender());
    private readonly resizeObserver = new ResizeObserver(() => this.scheduleRender());
    private canvas?: HTMLElement;
    private selection?: SelectedDiagramText;
    private drag?: HandleDrag;
    private frame?: number;

    constructor(private readonly canvasId: string, private readonly dispatcher: IActionDispatcher) {
        const { signal } = this.events;
        this.overlay.addEventListener('click', event => event.stopPropagation(), { signal });
        this.overlay.addEventListener('pointerdown', event => this.startDrag(event), { signal });
        this.overlay.addEventListener('pointermove', event => this.moveDrag(event), { signal });
        this.overlay.addEventListener('pointerup', event => {
            if (event.pointerId === this.drag?.pointerId) this.finishDrag(true);
        }, { signal });
        for (const type of ['pointercancel', 'lostpointercapture'] as const) {
            this.overlay.addEventListener(type, event => {
                if (event.pointerId === this.drag?.pointerId) this.finishDrag(false);
            }, { signal });
        }
        window.addEventListener('blur', () => this.finishDrag(false), { signal });
        window.addEventListener('keydown', event => {
            if (event.key === 'Escape' && this.drag) {
                event.preventDefault();
                event.stopPropagation();
                this.finishDrag(false);
            }
        }, { capture: true, signal });
    }

    select(selection?: SelectedDiagramText): void {
        // The GLSP viewer can replace its host element when it first renders.
        const canvas = document.getElementById(this.canvasId) ?? undefined;
        if (this.selection?.id !== selection?.id || this.canvas !== canvas) {
            this.finishDrag(false);
            this.mutationObserver.disconnect();
            this.resizeObserver.disconnect();
            this.canvas = canvas;
            if (selection && canvas) {
                this.mutationObserver.observe(canvas, { subtree: true, childList: true, attributes: true, characterData: true });
                this.resizeObserver.observe(canvas);
            }
        }
        this.selection = selection;
        this.scheduleRender();
    }

    dispose(): void {
        this.finishDrag(false);
        this.events.abort();
        this.mutationObserver.disconnect();
        this.resizeObserver.disconnect();
        if (this.frame !== undefined) cancelAnimationFrame(this.frame);
        this.setVisible(false);
    }

    private getGeometry(): { corners: Point[]; top: Point; rotation: Point; center: Point; bounds: Bounds; centered: boolean } | undefined {
        if (!this.selection || !this.canvas) return undefined;
        const elementId = CSS.escape(`${this.canvasId}_${this.selection.id}`);
        const element = this.canvas.querySelector(`#${elementId}`);
        const text = element instanceof SVGTextElement ? element : element?.querySelector('text');
        if (!text) return undefined;

        const matrix = text.getScreenCTM();
        if (!matrix) return undefined;
        const zoom = Math.hypot(matrix.a, matrix.b);
        const bounds = text.getBBox();
        if (!(zoom > 0) || bounds.width <= 0 || bounds.height <= 0) return undefined;

        const padding = 6 / zoom;
        const left = bounds.x - padding;
        const right = bounds.x + bounds.width + padding;
        const top = bounds.y - padding;
        const bottom = bounds.y + bounds.height + padding;
        const midX = (left + right) / 2;
        const toScreen = (x: number, y: number): Point => new DOMPoint(x, y).matrixTransform(matrix);
        return {
            corners: [toScreen(left, top), toScreen(right, top), toScreen(right, bottom), toScreen(left, bottom)],
            top: toScreen(midX, top),
            rotation: toScreen(midX, top - 22 / zoom),
            center: toScreen(midX, (top + bottom) / 2),
            bounds,
            centered: !!text.closest('[data-edge-type="instance"]')
        };
    }

    private scheduleRender(): void {
        if (this.frame !== undefined) return;
        this.frame = requestAnimationFrame(() => {
            this.frame = undefined;
            const geometry = this.getGeometry();
            this.setVisible(!!geometry);
            if (!geometry) return;

            this.outline.setAttribute('points', geometry.corners.map(({ x, y }) => `${x},${y}`).join(' '));
            this.stem.setAttribute('x1', String(geometry.top.x));
            this.stem.setAttribute('y1', String(geometry.top.y));
            this.stem.setAttribute('x2', String(geometry.rotation.x));
            this.stem.setAttribute('y2', String(geometry.rotation.y));
            [...geometry.corners, geometry.rotation].forEach(({ x, y }, index) => {
                this.handles[index].setAttribute('cx', String(x));
                this.handles[index].setAttribute('cy', String(y));
            });
        });
    }

    private setVisible(visible: boolean): void {
        this.group.setAttribute('visibility', visible ? 'visible' : 'hidden');
        // The text outline replaces the note's regular selection border.
        if (this.canvas && this.canvas.classList.contains('has-text-handles') !== visible) {
            this.canvas.classList.toggle('has-text-handles', visible);
        }
    }

    private startDrag(event: PointerEvent): void {
        const handle = event.target;
        const origin = this.selection;
        if (!(handle instanceof SVGCircleElement) || !handle.dataset.textHandle || event.button !== 0 || !origin || this.drag) return;
        const geometry = this.getGeometry();
        if (!geometry) return;

        event.preventDefault();
        handle.setPointerCapture(event.pointerId);
        this.drag = {
            pointerId: event.pointerId, handle, origin, center: geometry.center,
            start: { x: event.clientX, y: event.clientY }, latest: origin,
            bounds: geometry.bounds, centered: geometry.centered,
            anchor: getTextAnchor(geometry.bounds, geometry.centered, origin.rotation)
        };
    }

    private moveDrag(event: PointerEvent): void {
        const drag = this.drag;
        if (!drag || drag.pointerId !== event.pointerId) return;
        const { origin, center, start } = drag;
        const initial = { x: start.x - center.x, y: start.y - center.y };
        const current = { x: event.clientX - center.x, y: event.clientY - center.y };
        let { fontSize, rotation } = origin;
        if (drag.handle.dataset.textHandle === 'rotate') {
            const radians = Math.atan2(current.y, current.x) - Math.atan2(initial.y, initial.x);
            rotation = Math.round(origin.rotation + radians * 180 / Math.PI) % 360;
        } else {
            const scale = (current.x * initial.x + current.y * initial.y) / (initial.x ** 2 + initial.y ** 2);
            fontSize = Math.max(1, Math.round(origin.fontSize * scale * 10) / 10);
        }
        if (fontSize === drag.latest.fontSize && rotation === drag.latest.rotation) return;
        drag.latest = { fontSize, rotation };
        // Match the alignment GLSP will recalculate when the new size and rotation are committed.
        const anchor = getTextAnchor(drag.bounds, drag.centered, rotation, fontSize / origin.fontSize);
        const offset = { x: drag.anchor.x - anchor.x, y: drag.anchor.y - anchor.y };
        void this.dispatcher.dispatch(previewDiagramTextStyle(origin.id, { fontSize, rotation, offset }));
    }

    private finishDrag(commit: boolean): void {
        const drag = this.drag;
        if (!drag) return;
        this.drag = undefined;
        if (drag.handle.hasPointerCapture(drag.pointerId)) drag.handle.releasePointerCapture(drag.pointerId);

        const { origin, latest } = drag;
        void this.dispatcher.dispatch(previewDiagramTextStyle(origin.id));
        if (commit && (latest.fontSize !== origin.fontSize || latest.rotation !== origin.rotation)) {
            void this.dispatcher.dispatch(setDiagramTextStyle({ id: origin.id, ...latest }));
        }
    }
}
