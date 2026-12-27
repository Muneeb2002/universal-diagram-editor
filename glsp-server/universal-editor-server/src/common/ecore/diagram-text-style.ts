import { GLabel } from '@eclipse-glsp/server';

export interface DiagramTextStyle {
    fontSize?: number;
    rotation?: number;
}

export function readDiagramTextStyle(value: unknown): DiagramTextStyle | undefined {
    const style = value as DiagramTextStyle | undefined;
    const fontSize = typeof style?.fontSize === 'number' && Number.isFinite(style.fontSize) && style.fontSize >= 1
        ? style.fontSize : undefined;
    const rotation = typeof style?.rotation === 'number' && Number.isFinite(style.rotation) ? style.rotation % 360 : 0;
    if (fontSize === undefined && rotation === 0) return undefined;
    return {
        ...(fontSize === undefined ? {} : { fontSize }),
        ...(rotation === 0 ? {} : { rotation })
    };
}

export function setDiagramTextStyle(label: GLabel, style: DiagramTextStyle | undefined): void {
    const args = { ...label.args };
    delete args.fontSize;
    delete args.rotation;
    label.args = { ...args, ...style };
}
