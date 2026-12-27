import { FeedbackCommand } from '@eclipse-glsp/client';
import { Action, CommandExecutionContext, CommandReturn, Operation, TYPES } from '@eclipse-glsp/sprotty';
import { inject, injectable } from 'inversify';
import { DiagramTextLabel, DiagramTextPreview, DiagramTextStyle } from './diagram-text-label-view';

export interface SelectedDiagramText extends DiagramTextStyle {
    id: string;
}

export function setDiagramTextStyle(selection: SelectedDiagramText): Operation & { labelId: string } & DiagramTextStyle {
    const { id, fontSize, rotation } = selection;
    return { kind: 'setDiagramTextStyle', isOperation: true, labelId: id, fontSize, rotation: rotation % 360 };
}

interface PreviewDiagramTextStyleAction extends Action {
    labelId: string;
    style?: DiagramTextPreview;
}

export function previewDiagramTextStyle(labelId: string, style?: DiagramTextPreview): PreviewDiagramTextStyleAction {
    return { kind: PreviewDiagramTextStyleCommand.KIND, labelId, style };
}

@injectable()
export class PreviewDiagramTextStyleCommand extends FeedbackCommand {
    static readonly KIND = 'previewDiagramTextStyle';

    @inject(TYPES.Action) protected action: PreviewDiagramTextStyleAction;

    execute(context: CommandExecutionContext): CommandReturn {
        const label = context.root.index.getById(this.action.labelId);
        if (label instanceof DiagramTextLabel) label.previewStyle = this.action.style;
        return context.root;
    }
}
