import { ChangeRoutingPointsOperation } from '@eclipse-glsp/protocol';
import { GEdge, GModelChangeRoutingPointsOperationHandler } from '@eclipse-glsp/server';
import { inject, injectable } from 'inversify';
import { DiagramPositionStorage } from '../diagram-position-storage';

@injectable()
export class EcoreChangeRoutingPointsOperationHandler extends GModelChangeRoutingPointsOperationHandler {
    @inject(DiagramPositionStorage) private readonly positions: DiagramPositionStorage;

    override async executeChangeRoutingPoints(operation: ChangeRoutingPointsOperation): Promise<void> {
        await super.executeChangeRoutingPoints(operation);
        if (this.modelState.get('viewMode') !== 'metamodel') return;
        for (const { elementId } of operation.newRoutingPoints) {
            const edge = this.modelState.index.findByClass(elementId, GEdge);
            if (edge) this.positions.updateRoute(elementId, edge.routingPoints);
        }
    }
}
