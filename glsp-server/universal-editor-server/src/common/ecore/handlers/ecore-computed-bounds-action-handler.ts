import type { ComputedBoundsAction } from '@eclipse-glsp/protocol';
import { ComputedBoundsActionHandler, GModelRoot } from '@eclipse-glsp/server';
import { inject, injectable } from 'inversify';
import { DiagramPositionStorage } from '../diagram-position-storage';

@injectable()
export class EcoreComputedBoundsActionHandler extends ComputedBoundsActionHandler {
    @inject(DiagramPositionStorage) private readonly positions: DiagramPositionStorage;

    protected override applyBounds(root: GModelRoot, action: ComputedBoundsAction): void {
        const index = this.modelState.index;
        // Rendered instance routes include generated corners and must not become manual bends.
        const manualRoutes = this.modelState.get('viewMode') === 'metamodel' ? this.positions.getAllRoutes() : undefined;
        const routes = action.routes?.filter(route => index.get(route.elementId)?.type !== 'edge:instance' &&
            !manualRoutes?.has(route.elementId));
        super.applyBounds(root, { ...action, routes });
    }
}
