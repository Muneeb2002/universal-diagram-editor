import { randomUUID } from 'node:crypto';
import { CreateNodeOperation, Point } from '@eclipse-glsp/protocol';
import { Command, GModelCreateNodeOperationHandler, GModelRoot, GNode } from '@eclipse-glsp/server';
import { injectable } from 'inversify';
import { createDiagramTextNode, DIAGRAM_TEXT_MODEL_KEY, DIAGRAM_TEXT_TYPE } from '../diagram-text';

@injectable()
export class CreateDiagramTextOperationHandler extends GModelCreateNodeOperationHandler {
    readonly elementTypeIds = [DIAGRAM_TEXT_TYPE];
    readonly label = 'Text';

    override createCommand(operation: CreateNodeOperation): Command | undefined {
        if (this.modelState.get('viewMode') !== 'instance' ||
            !this.modelState.root?.args?.[DIAGRAM_TEXT_MODEL_KEY] ||
            !Number.isFinite(operation.location?.x) || !Number.isFinite(operation.location?.y)) return undefined;
        return this.commandOf(() => this.executeCreation(operation));
    }

    override getContainer(): GModelRoot {
        return this.modelState.root;
    }

    override getRelativeLocation(operation: CreateNodeOperation): Point | undefined {
        return operation.location;
    }

    createNode(_operation: CreateNodeOperation, position = Point.ORIGIN): GNode {
        return createDiagramTextNode({ id: `diagram-text-${randomUUID()}`, text: 'Text', position });
    }
}
