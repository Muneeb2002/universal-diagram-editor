import { Point } from '@eclipse-glsp/protocol';
import { GLabel, GNode } from '@eclipse-glsp/server';
import { DiagramTextStyle, setDiagramTextStyle } from './diagram-text-style';

export const DIAGRAM_TEXT_TYPE = 'ecore:diagram-text';
export const DIAGRAM_NOTE_LABEL_TYPE = 'label:diagram-note';
export const DIAGRAM_TEXT_MODEL_KEY = 'diagramTextModelKey';

export interface DiagramText {
    id: string;
    text: string;
    position: Point;
    textStyle?: DiagramTextStyle;
}

export function isDiagramText(value: unknown): value is DiagramText {
    const text = value as Partial<DiagramText> | null;
    return !!text && typeof text.id === 'string' && !!text.id && typeof text.text === 'string' &&
        !!text.position && Number.isFinite(text.position.x) && Number.isFinite(text.position.y);
}

export function createDiagramTextNode(text: DiagramText): GNode {
    const label = new GLabel();
    label.id = `${text.id}_label`;
    label.type = DIAGRAM_NOTE_LABEL_TYPE;
    label.text = text.text;
    if (text.textStyle) setDiagramTextStyle(label, text.textStyle);

    const node = new GNode();
    node.id = text.id;
    node.type = DIAGRAM_TEXT_TYPE;
    node.position = { ...text.position };
    node.size = { width: 60, height: 24 };
    node.layout = 'hbox';
    node.layoutOptions = { paddingLeft: 6, paddingRight: 6, paddingTop: 4, paddingBottom: 4 };
    node.children = [label];
    return node;
}
