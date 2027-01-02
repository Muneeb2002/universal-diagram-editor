export const RECTANGLE_CORNERS = ['top-left', 'top-right', 'bottom-left', 'bottom-right'] as const;
export type RectangleCorner = typeof RECTANGLE_CORNERS[number];

export function readCornerRadius(value: unknown): number | undefined {
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
}

/** An omitted selection rounds all corners. An empty selection keeps all of them square. */
export function readRoundedCorners(value: unknown): RectangleCorner[] | undefined {
    if (!Array.isArray(value)) return undefined;
    const corners = RECTANGLE_CORNERS.filter(corner => value.includes(corner));
    return corners.length === RECTANGLE_CORNERS.length ? undefined : corners;
}

export function getRectangleOutline(
    width: number, height: number, radiusValue: unknown, roundedCorners: unknown
): { radius: number; path?: string } {
    const radius = Math.max(0, Math.min(readCornerRadius(radiusValue) ?? 0, width / 2, height / 2));
    const corners = readRoundedCorners(roundedCorners);
    if (!radius || !corners) return { radius };
    if (!corners.length) return { radius: 0 };

    const [topLeft, topRight, bottomLeft, bottomRight] = RECTANGLE_CORNERS.map(corner => corners.includes(corner) ? radius : 0);
    const arc = (r: number, x: number, y: number): string => r ? `A ${r} ${r} 0 0 1 ${x} ${y}` : '';
    const path = [
        `M ${topLeft} 0 H ${width - topRight}`, arc(topRight, width, topRight),
        `V ${height - bottomRight}`, arc(bottomRight, width - bottomRight, height),
        `H ${bottomLeft}`, arc(bottomLeft, 0, height - bottomLeft),
        `V ${topLeft}`, arc(topLeft, topLeft, 0), 'Z'
    ].filter(Boolean).join(' ');
    return { radius, path };
}
