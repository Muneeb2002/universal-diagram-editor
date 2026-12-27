import { Operation } from '@eclipse-glsp/protocol';
import { Command, GLabel, GModelOperationHandler } from '@eclipse-glsp/server';
import { injectable } from 'inversify';
import { DIAGRAM_NOTE_LABEL_TYPE } from '../diagram-text';
import { readDiagramTextStyle, setDiagramTextStyle } from '../diagram-text-style';
import { INSTANCE_NAME_LABEL_TYPE } from '../instance-model-types';

interface SetDiagramTextStyleOperation extends Operation {
    labelId: string;
    fontSize: number;
    rotation: number;
}

@injectable()
export class SetDiagramTextStyleOperationHandler extends GModelOperationHandler {
    readonly operationType = 'setDiagramTextStyle';

    override createCommand(operation: SetDiagramTextStyleOperation): Command | undefined {
        if (this.modelState.get('viewMode') !== 'instance' ||
            typeof operation.labelId !== 'string' ||
            !Number.isFinite(operation.fontSize) || operation.fontSize < 1 ||
            !Number.isFinite(operation.rotation)) return undefined;

        const label = this.modelState.index.findByClass(operation.labelId, GLabel);
        if (!label || (label.type !== DIAGRAM_NOTE_LABEL_TYPE && label.type !== INSTANCE_NAME_LABEL_TYPE)) return undefined;

        const defaultFontSize = label.parent.type === 'edge:instance' ? 11 : 12;
        const style = readDiagramTextStyle({
            fontSize: operation.fontSize === defaultFontSize ? undefined : operation.fontSize,
            rotation: operation.rotation
        });
        const previous = readDiagramTextStyle(label.args);
        if (style?.fontSize === previous?.fontSize && style?.rotation === previous?.rotation) return undefined;

        return this.commandOf(() => setDiagramTextStyle(label, style));
    }
}
