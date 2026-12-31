import { EditorContextService, GLSPActionDispatcher } from '@eclipse-glsp/client';
import type { Disposable, Point } from '@eclipse-glsp/sprotty';
import type { RequestAction, ResponseAction } from '@eclipse-glsp/protocol';
import type { EcoreToolbar } from './ecore-toolbar';

interface Anchor {
    instanceId: string;
    point: Point;
}

interface Choice {
    flowClass: string;
    targetClass?: string;
}

interface ConnectionResponse extends ResponseAction {
    kind: 'instanceConnectionResponse';
    choices: Choice[];
    error?: string;
}

interface ConnectionRequest extends RequestAction<ConnectionResponse> {
    kind: 'instanceConnection';
    source: Anchor;
    target: Anchor | { position: Point; containerId?: string };
    choice?: Choice;
}

interface Drag {
    pointerId: number;
    port: SVGGElement;
    source: Anchor;
    start: Point;
    moved: boolean;
}

const PORT = '.instance-connection-port';
const NODE = '[data-svg-metadata-type="ecore:instance"][data-instance-id]';
const SVG_NS = 'http://www.w3.org/2000/svg';

export class InstanceConnectionController implements Disposable {
    private readonly events = new AbortController();
    private readonly preview = document.createElementNS(SVG_NS, 'svg');
    private readonly previewPath = document.createElementNS(SVG_NS, 'path');
    private readonly handles = document.createElementNS(SVG_NS, 'g');
    private readonly handlePorts = new WeakMap<Element, SVGGElement>();
    private readonly menu = document.createElement('div');
    private readonly observer = new MutationObserver(() => this.scheduleHandles());
    private readonly resizeObserver = new ResizeObserver(() => this.scheduleHandles());
    private frame?: number;
    private drag?: Drag;
    private hovered?: SVGGElement;
    private canvas?: HTMLElement;
    private currentDrop?: object;
    private observedView?: HTMLElement;
    private readonly editorSubscriptions: Disposable[];

    constructor(
        private readonly editor: EditorContextService,
        private readonly dispatcher: GLSPActionDispatcher,
        private readonly toolbar: EcoreToolbar
    ) {
        this.preview.classList.add('instance-connection-preview');
        this.preview.setAttribute('aria-hidden', 'true');
        this.previewPath.classList.add('instance-connection-line');
        this.preview.append(this.previewPath, this.handles);
        this.menu.className = 'instance-connection-menu';
        this.menu.setAttribute('role', 'dialog');
        this.menu.setAttribute('aria-label', 'Create connection');
        this.menu.tabIndex = -1;
        this.menu.hidden = true;
        document.body.append(this.preview, this.menu);

        const options = { capture: true, signal: this.events.signal };
        document.addEventListener('pointerdown', event => this.start(event), options);
        document.addEventListener('pointermove', event => this.move(event), options);
        document.addEventListener('pointerup', event => this.end(event), options);
        document.addEventListener('pointercancel', () => this.clearDrag(), options);
        document.addEventListener('keydown', event => {
            if (event.key === 'Escape' && (this.drag || this.currentDrop)) {
                event.preventDefault();
                event.stopImmediatePropagation();
                this.clearDrag();
                this.closeMenu();
            }
        }, options);
        window.addEventListener('blur', () => this.clearDrag(), options);
        window.addEventListener('resize', () => this.scheduleHandles(), options);
        this.editorSubscriptions = [
            editor.onModelRootChanged(() => {
                this.scheduleHandles();
                if (window.currentViewMode !== 'instance') {
                    this.clearDrag();
                    this.closeMenu();
                }
            }),
            editor.onSelectionChanged(() => this.scheduleHandles()),
            editor.onEditModeChanged(() => {
                this.scheduleHandles();
                if (editor.isReadonly) {
                    this.clearDrag();
                    this.closeMenu();
                }
            })
        ];
        this.scheduleHandles();
    }

    dispose(): void {
        this.events.abort();
        this.editorSubscriptions.forEach(subscription => subscription.dispose());
        this.observer.disconnect();
        this.resizeObserver.disconnect();
        if (this.frame !== undefined) cancelAnimationFrame(this.frame);
        this.clearDrag();
        this.closeMenu();
        this.preview.remove();
        this.menu.remove();
    }

    private start(event: PointerEvent): void {
        if (!(event.target instanceof Element) || this.menu.contains(event.target)) return;
        this.closeMenu();
        if (this.drag || this.editor.isReadonly || window.currentViewMode !== 'instance' || event.button !== 0 || !event.isPrimary) return;
        const canvas = document.getElementById(this.editor.clientId);
        const port = this.handlePorts.get(event.target) ?? event.target.closest<SVGGElement>(`${PORT}.selected`);
        if (!port || !canvas?.contains(port)) return;
        const source = this.getAnchor(port);
        if (!source) return;

        event.preventDefault();
        event.stopImmediatePropagation();
        this.canvas = canvas;
        this.drag = { port, source, pointerId: event.pointerId, start: { x: event.clientX, y: event.clientY }, moved: false };
        canvas.classList.add('instance-connecting');
        this.handles.replaceChildren();
    }

    private move(event: PointerEvent): void {
        const drag = this.drag;
        if (!drag || drag.pointerId !== event.pointerId) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        if (window.currentViewMode !== 'instance') {
            this.clearDrag();
            return;
        }
        const point = { x: event.clientX, y: event.clientY };
        drag.moved ||= Math.hypot(drag.start.x - point.x, drag.start.y - point.y) >= 4;
        const origin = this.getDragOrigin(drag);
        if (!origin) return;
        const target = this.findPort(point);
        if (this.hovered !== target) {
            this.hovered?.classList.remove('connection-hover');
            this.hovered = target;
            this.hovered?.classList.add('connection-hover');
        }
        const end = (target && this.screenPoint(target)) ?? point;
        const length = Math.hypot(end.x - origin.x, end.y - origin.y);
        if (length < 1) {
            this.previewPath.removeAttribute('d');
            return;
        }
        const ux = (end.x - origin.x) / length;
        const uy = (end.y - origin.y) / length;
        const bx = end.x - ux * 10;
        const by = end.y - uy * 10;
        this.previewPath.setAttribute('d', `M ${origin.x} ${origin.y} L ${end.x} ${end.y} M ${bx + uy * 5} ${by - ux * 5} L ${end.x} ${end.y} L ${bx - uy * 5} ${by + ux * 5}`);
    }

    private end(event: PointerEvent): void {
        const drag = this.drag;
        if (!drag || drag.pointerId !== event.pointerId) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        const point = { x: event.clientX, y: event.clientY };
        const target = this.getDropTarget(point);
        this.clearDrag();
        if (!target || (!drag.moved && Math.hypot(drag.start.x - point.x, drag.start.y - point.y) < 4)) return;
        void this.completeDrop(drag.source, target, point);
    }

    private clearDrag(): void {
        this.canvas?.classList.remove('instance-connecting');
        this.hovered?.classList.remove('connection-hover');
        this.previewPath.removeAttribute('d');
        this.hovered = undefined;
        this.drag = undefined;
        this.canvas = undefined;
        if (!this.events.signal.aborted) this.scheduleHandles();
    }

    private scheduleHandles(): void {
        if (this.frame !== undefined) return;
        this.frame = requestAnimationFrame(() => {
            this.frame = undefined;
            const view = document.getElementById(this.editor.clientId) ?? undefined;
            this.observeView(view);
            this.handles.replaceChildren();
            if (this.drag || this.editor.isReadonly || window.currentViewMode !== 'instance') return;
            const svg = view?.querySelector('svg.sprotty-graph');
            if (!svg) return;
            const rect = svg.getBoundingClientRect();
            this.preview.style.clipPath = `inset(${Math.max(0, rect.top)}px ${Math.max(0, innerWidth - rect.right)}px ${Math.max(0, innerHeight - rect.bottom)}px ${Math.max(0, rect.left)}px)`;
            svg.querySelectorAll<SVGGElement>(`${PORT}.selected`).forEach(port => {
                const matrix = port.getScreenCTM();
                if (!matrix) return;
                const angle = Math.atan2(matrix.b, matrix.a) * 180 / Math.PI;
                const arrow = document.createElementNS(SVG_NS, 'path');
                arrow.classList.add('instance-connection-arrow');
                arrow.setAttribute('d', 'M 4 -2 L 16 -2 L 16 -7 L 25 0 L 16 7 L 16 2 L 4 2 Z');
                arrow.setAttribute('transform', `translate(${matrix.e} ${matrix.f}) rotate(${angle})`);
                this.handlePorts.set(arrow, port);
                this.handles.append(arrow);
            });
        });
    }

    private observeView(view?: HTMLElement): void {
        if (view === this.observedView) return;
        this.observer.disconnect();
        this.resizeObserver.disconnect();
        this.observedView = view;
        if (view) {
            this.observer.observe(view, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'transform'] });
            this.resizeObserver.observe(view);
        }
        if (this.drag) {
            this.canvas?.classList.remove('instance-connecting');
            this.canvas = view;
            this.canvas?.classList.add('instance-connecting');
        }
    }

    private getAnchor(port: SVGGElement): Anchor | undefined {
        const instanceId = port.closest(NODE)?.getAttribute('data-instance-id');
        return instanceId ? { instanceId, point: { x: Number(port.dataset.portX), y: Number(port.dataset.portY) } } : undefined;
    }

    private screenPoint(port: SVGGElement): Point | undefined {
        const matrix = port.getScreenCTM();
        return matrix ? new DOMPoint().matrixTransform(matrix) : undefined;
    }

    private getDragOrigin(drag: Drag): Point | undefined {
        if (drag.port.isConnected) return this.screenPoint(drag.port);
        // The GLSP viewer can replace the selected node while applying a server update.
        const node = document.getElementById(`${this.editor.clientId}_${drag.source.instanceId}`);
        const replacement = Array.from(node?.querySelectorAll<SVGGElement>(`:scope > ${PORT}`) ?? []).find(port =>
            Number(port.dataset.portX) === drag.source.point.x && Number(port.dataset.portY) === drag.source.point.y
        );
        if (!replacement) return undefined;
        drag.port = replacement;
        return this.screenPoint(replacement);
    }

    private getCanvasHit(point: Point): Element | undefined {
        const hit = document.elementFromPoint(point.x, point.y);
        return hit && this.canvas?.contains(hit) && hit.closest('svg.sprotty-graph') ? hit : undefined;
    }

    private findPort(point: Point): SVGGElement | undefined {
        if (!this.getCanvasHit(point)) return undefined;
        let closest: SVGGElement | undefined;
        let distance = 12;
        this.canvas?.querySelectorAll<SVGGElement>(`svg.sprotty-graph ${PORT}`).forEach(port => {
            const center = this.screenPoint(port);
            if (!center) return;
            const candidateDistance = Math.hypot(center.x - point.x, center.y - point.y);
            if (candidateDistance <= distance) {
                closest = port;
                distance = candidateDistance;
            }
        });
        return closest;
    }

    private getDropTarget(point: Point): ConnectionRequest['target'] | undefined {
        const hit = this.getCanvasHit(point);
        const viewport = hit?.closest('svg.sprotty-graph')?.querySelector<SVGGElement>(':scope > g');
        if (!viewport) return undefined;
        const port = this.findPort(point);
        if (port) return this.getAnchor(port);

        const matrix = viewport.getScreenCTM()?.inverse();
        if (!matrix) return undefined;
        const { x, y } = new DOMPoint(point.x, point.y).matrixTransform(matrix);
        let containerId: string | undefined;
        let area = Infinity;
        viewport.querySelectorAll<SVGRectElement>(`${NODE} > .instance-bounds`).forEach(bounds => {
            const rect = bounds.getBoundingClientRect();
            const candidateArea = rect.width * rect.height;
            if (point.x >= rect.left && point.x <= rect.right && point.y >= rect.top && point.y <= rect.bottom && candidateArea < area) {
                containerId = bounds.parentElement?.getAttribute('data-instance-id') ?? undefined;
                area = candidateArea;
            }
        });
        return { position: { x, y }, containerId };
    }

    private async completeDrop(source: Anchor, target: ConnectionRequest['target'], point: Point): Promise<void> {
        const drop = {};
        this.currentDrop = drop;
        const request: ConnectionRequest = {
            kind: 'instanceConnection', requestId: '', source, target, ...this.toolbar.getConnectionCreationScope()
        };
        this.showMenu(point, 'Checking connections…');
        const isCurrent = (): boolean => this.currentDrop === drop && window.currentViewMode === 'instance';

        const create = async (choice: Choice): Promise<void> => {
            this.showMenu(point, 'Creating connection…');
            try {
                const result = await this.request({ ...request, requestId: '', choice });
                if (!isCurrent()) return;
                if (result.error) this.showMenu(point, result.error);
                else this.closeMenu();
            } catch (error) {
                if (isCurrent()) this.showMenu(point, error instanceof Error ? error.message : String(error));
            }
        };

        try {
            const result = await this.request(request);
            if (!isCurrent()) return;
            if (result.error || !result.choices.length) {
                this.showMenu(point, result.error || 'No allowed connection at this location.');
            } else if ('instanceId' in target && result.choices.length === 1) {
                await create(result.choices[0]);
            } else {
                this.showMenu(point, 'instanceId' in target ? 'Choose flow type' : 'Create and connect', result.choices, create);
            }
        } catch (error) {
            if (isCurrent()) this.showMenu(point, error instanceof Error ? error.message : String(error));
        }
    }

    private async request(action: ConnectionRequest): Promise<ConnectionResponse> {
        const response = await this.dispatcher.requestUntil(action, 8000);
        if (!response) throw new Error('The server did not respond to the connection request.');
        return response;
    }

    private showMenu(point: Point, title: string, choices: Choice[] = [], onSelect?: (choice: Choice) => void): void {
        const heading = document.createElement('strong');
        heading.textContent = title;
        heading.setAttribute('role', 'status');
        this.menu.replaceChildren(heading);
        for (const choice of choices) {
            const button = document.createElement('button');
            button.type = 'button';
            button.textContent = choice.targetClass ? `${choice.targetClass} · ${choice.flowClass}` : choice.flowClass;
            button.addEventListener('click', () => onSelect?.(choice));
            this.menu.append(button);
        }
        this.menu.hidden = false;
        this.menu.style.left = `${Math.max(8, Math.min(point.x + 8, window.innerWidth - this.menu.offsetWidth - 8))}px`;
        this.menu.style.top = `${Math.max(8, Math.min(point.y + 8, window.innerHeight - this.menu.offsetHeight - 8))}px`;
        (this.menu.querySelector('button') ?? this.menu).focus({ preventScroll: true });
    }

    private closeMenu(): void {
        this.currentDrop = undefined;
        this.menu.hidden = true;
        this.menu.replaceChildren();
    }
}
