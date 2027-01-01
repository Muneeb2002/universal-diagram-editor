import type { Point } from '@eclipse-glsp/protocol';

export function readRoutingPoints(value: unknown): Point[] | undefined {
    if (!Array.isArray(value) || !value.length ||
        !value.every(point => Number.isFinite(point?.x) && Number.isFinite(point?.y))) {
        return undefined;
    }
    return value.map(({ x, y }) => ({ x, y }));
}
