import { Bounds, Dimension, Point } from '@eclipse-glsp/sprotty';
import { getCircleRadius } from './instance-shape-anchor';

/** Coordinates between 0 and 1 within the displayed shape. */
export type ConnectionPoint = Point;
export type ConnectionSide = 'left' | 'right' | 'top' | 'bottom';

export function getConnectionSide(pin: Point, frame: Bounds, preferred: ConnectionSide = 'right'): ConnectionSide {
    const distances: Record<ConnectionSide, number> = {
        left: pin.x - frame.x, right: frame.x + frame.width - pin.x,
        top: pin.y - frame.y, bottom: frame.y + frame.height - pin.y
    };
    const sides: ConnectionSide[] = ['left', 'right', 'top', 'bottom'];
    return sides.reduce((nearest, side) => distances[side] < distances[nearest] ? side : nearest, preferred);
}

export interface ConnectionPointShape {
    type: string;
    width: number;
    height: number;
    svgContent?: string;
    connectionPoints?: ConnectionPoint[];
}

export function readConnectionPoints(value: unknown): ConnectionPoint[] | undefined {
    if (!Array.isArray(value)) return undefined;
    const points = value.filter((point): point is ConnectionPoint => point &&
        Number.isFinite(point.x) && point.x >= 0 && point.x <= 1 &&
        Number.isFinite(point.y) && point.y >= 0 && point.y <= 1
    ).map(({ x, y }) => ({ x, y }));
    return points.length ? points : undefined;
}

const svgAspects = new WeakMap<ConnectionPointShape, { content: string; ratio?: number }>();

function getSvgAspectRatio(shape: ConnectionPointShape): number | undefined {
    const content = shape.svgContent;
    if (!content) return undefined;
    const cached = svgAspects.get(shape);
    if (cached?.content === content) return cached.ratio;

    const svg = new DOMParser().parseFromString(content, 'image/svg+xml').documentElement;
    const viewBox = svg.getAttribute('viewBox')?.trim().split(/[\s,]+/).map(Number);
    const width = viewBox?.[2] ?? parseFloat(svg.getAttribute('width') ?? '');
    const height = viewBox?.[3] ?? parseFloat(svg.getAttribute('height') ?? '');
    const ratio = Number.isFinite(width) && width > 0 && Number.isFinite(height) && height > 0 ? width / height : undefined;
    svgAspects.set(shape, { content, ratio });
    return ratio;
}

export function getConnectionPointFrame(shape: ConnectionPointShape, size: Dimension = shape): Bounds {
    const { width, height } = size;
    if (shape.type === 'circle') {
        const diameter = 2 * getCircleRadius(width, height);
        return { x: (width - diameter) / 2, y: (height - diameter) / 2, width: diameter, height: diameter };
    }
    if (shape.type === 'custom-svg') {
        const ratio = getSvgAspectRatio(shape);
        if (ratio) {
            const fittedWidth = Math.min(width, height * ratio);
            const fittedHeight = fittedWidth / ratio;
            return { x: (width - fittedWidth) / 2, y: (height - fittedHeight) / 2, width: fittedWidth, height: fittedHeight };
        }
    }
    return { x: 0, y: 0, width, height };
}

export function resolveConnectionPoint(point: ConnectionPoint, frame: Bounds): Point {
    return { x: frame.x + point.x * frame.width, y: frame.y + point.y * frame.height };
}
