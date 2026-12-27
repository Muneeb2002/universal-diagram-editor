/** @jsx svg */
import { GLabel, GLabelView, Point, RenderingContext, setAttr, setClass, svg } from '@eclipse-glsp/sprotty';
import { injectable } from 'inversify';
import { VNode } from 'snabbdom';

export const DIAGRAM_NOTE_LABEL_TYPE = 'label:diagram-note';
export const INSTANCE_NAME_LABEL_TYPE = 'label:instance-name';

export interface DiagramTextStyle {
    fontSize: number;
    rotation: number;
}

export interface DiagramTextPreview extends DiagramTextStyle {
    offset: Point;
}

export class DiagramTextLabel extends GLabel {
    declare readonly args?: Partial<DiagramTextStyle>;
    previewStyle?: DiagramTextPreview;
}

@injectable()
export class DiagramTextLabelView extends GLabelView {
    override render(label: Readonly<DiagramTextLabel>, context: RenderingContext): VNode | undefined {
        const text = super.render(label, context);
        if (!text) return undefined;

        const style = label.previewStyle ?? label.args;
        const fontSize = style?.fontSize;
        if (typeof fontSize === 'number' && Number.isFinite(fontSize) && fontSize > 0) {
            setAttr(text, 'style', `--diagram-text-font-size: ${fontSize}px`);
        }

        const rotation = style?.rotation ?? 0;
        const offset = label.previewStyle?.offset;
        if (rotation === 0 && (!offset || (offset.x === 0 && offset.y === 0))) return text;

        // Let Sprotty position and measure the group while the glyphs rotate inside it.
        const translate = offset ? `translate(${offset.x} ${offset.y}) ` : '';
        setAttr(text, 'transform', `${translate}rotate(${rotation})`);
        setClass(text, 'selected', label.selected);
        return <g class-diagram-rotated-text={true}>{text}</g>;
    }
}
