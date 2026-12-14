import { Action, Bounds, BoundsAwareViewportCommand, GModelRoot, isViewport, limitViewport, Point, TYPES, Viewport } from '@eclipse-glsp/sprotty';
import { inject, injectable } from 'inversify';

export interface InstanceZoomAction extends Action {
    kind: typeof InstanceZoomCommand.KIND;
    direction: 'in' | 'out' | 'reset';
    center: Point;
}

@injectable()
export class InstanceZoomCommand extends BoundsAwareViewportCommand {
    static readonly KIND = 'instanceZoom';

    constructor(@inject(TYPES.Action) protected readonly action: InstanceZoomAction) {
        super(false);
    }

    protected override initialize(model: GModelRoot): void {
        if (!isViewport(model)) return;
        this.oldViewport = { scroll: model.scroll, zoom: model.zoom };
        const { zoomLimits, horizontalScrollLimits, verticalScrollLimits } = this.viewerOptions;
        this.newViewport = limitViewport(
            this.getNewViewport(Bounds.EMPTY, model), model.canvasBounds, horizontalScrollLimits, verticalScrollLimits, zoomLimits
        );
    }

    protected getElementIds(): string[] {
        return [];
    }

    protected getNewViewport(_bounds: Bounds, model: GModelRoot & Viewport): Viewport {
        if (this.action.direction === 'reset') return { zoom: 1, scroll: { x: 0, y: 0 } };

        const step = 1.25;
        const factor = this.action.direction === 'in' ? step : 1 / step;
        const { min, max } = this.viewerOptions.zoomLimits;
        const zoom = Math.min(max, Math.max(min, model.zoom * factor));
        const offset = 1 / model.zoom - 1 / zoom;
        // Keep the point in the middle of the canvas fixed as the scale changes.
        return {
            zoom,
            scroll: {
                x: model.scroll.x + offset * this.action.center.x,
                y: model.scroll.y + offset * this.action.center.y
            }
        };
    }
}
