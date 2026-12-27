import {
    Bounds,
    GConnectableElement,
    IAnchorComputer,
    ManhattanDiamondAnchor,
    ManhattanEllipticAnchor,
    ManhattanRectangularAnchor,
    Point
} from '@eclipse-glsp/sprotty';
import { injectable } from 'inversify';
import type { EcoreInstanceNode } from './metamodel-diagram-module';

export function getCircleRadius(width: number, height: number): number {
    const diameter = Math.max(1, Math.min(width, height));
    return Math.max(0.5, diameter / 2 - (diameter < 30 ? 0 : 10));
}

interface SvgOutline {
    viewBox: Bounds;
    bounds: Bounds;
    shape: 'rectangle' | 'ellipse' | 'diamond';
}

@injectable()
export class InstanceShapeAnchor implements IAnchorComputer {
    static readonly SHAPE_KIND = 'instance-shape';
    readonly kind = `manhattan:${InstanceShapeAnchor.SHAPE_KIND}`;

    private readonly anchors = {
        rectangle: new ManhattanRectangularAnchor(),
        ellipse: new ManhattanEllipticAnchor(),
        diamond: new ManhattanDiamondAnchor()
    };
    private readonly svgOutlines = new WeakMap<object, SvgOutline | undefined>();

    getAnchor(connectable: GConnectableElement, referencePoint: Point, offset = 0): Point {
        const node = connectable as EcoreInstanceNode;
        const shape = node.shapeConfig;
        const { x, y, width, height } = node.bounds;
        if (shape?.type === 'circle') {
            const diameter = 2 * getCircleRadius(width, height);
            return this.anchors.ellipse.getAnchor({ bounds: {
                x: x + (width - diameter) / 2, y: y + (height - diameter) / 2, width: diameter, height: diameter
            } } as GConnectableElement, referencePoint, offset);
        }

        if (shape?.type === 'custom-svg' && shape.svgContent) {
            if (!this.svgOutlines.has(shape)) this.svgOutlines.set(shape, this.readSvgOutline(shape.svgContent));
            const outline = this.svgOutlines.get(shape);
            if (outline) {
                // The SVG view preserves aspect ratio and centers the result inside the node.
                const { viewBox, bounds } = outline;
                const scale = Math.min(width / viewBox.width, height / viewBox.height);
                const outlineBounds = {
                    x: x + (width - scale * viewBox.width) / 2 + scale * (bounds.x - viewBox.x),
                    y: y + (height - scale * viewBox.height) / 2 + scale * (bounds.y - viewBox.y),
                    width: scale * bounds.width,
                    height: scale * bounds.height
                };
                return this.anchors[outline.shape].getAnchor({ bounds: outlineBounds } as GConnectableElement, referencePoint, offset);
            }
        }
        return this.anchors.rectangle.getAnchor(connectable, referencePoint, offset);
    }

    private readSvgOutline(content: string): SvgOutline | undefined {
        const svg = new DOMParser().parseFromString(content, 'image/svg+xml').documentElement;
        const values = svg.getAttribute('viewBox')?.trim().split(/[\s,]+/).map(Number);
        if (!values || values.length !== 4 || !values.every(Number.isFinite)) return undefined;
        const [x, y, width, height] = values;
        if (width <= 0 || height <= 0) return undefined;

        // The frame precedes its icons in the SVG. Match supported frame geometries.
        const frame = svg.querySelector('rect, circle, path, ellipse, polygon, polyline, line, use, image');
        if (!frame || frame.closest('[transform], defs, clipPath, mask')) return undefined;
        const outline = this.readSvgFrame(frame);
        if (!outline) return undefined;
        const { bounds, shape } = outline;
        if (bounds.width >= width / 2 && bounds.height >= height / 2 &&
            Bounds.includes(bounds, { x: x + width / 2, y: y + height / 2 })) {
            return { viewBox: { x, y, width, height }, bounds, shape };
        }
        return undefined;
    }

    private readSvgFrame(frame: Element): Omit<SvgOutline, 'viewBox'> | undefined {
        const number = (attribute: string): number => Number(frame.getAttribute(attribute) ?? 0);
        switch (frame.localName) {
            case 'rect':
                return { shape: 'rectangle', bounds: { x: number('x'), y: number('y'), width: number('width'), height: number('height') } };
            case 'circle':
            case 'ellipse': {
                const rx = number(frame.localName === 'circle' ? 'r' : 'rx');
                const ry = number(frame.localName === 'circle' ? 'r' : 'ry');
                return { shape: 'ellipse', bounds: { x: number('cx') - rx, y: number('cy') - ry, width: 2 * rx, height: 2 * ry } };
            }
            case 'path':
            case 'polygon': {
                const coords = frame.localName === 'polygon'
                    ? frame.getAttribute('points')
                    : frame.getAttribute('d')?.trim().match(/^M([0-9eE+.\s,L-]+)[zZ]$/)?.[1];
                const bounds = this.readDiamondBounds(coords ?? '');
                return bounds ? { shape: 'diamond', bounds } : undefined;
            }
            default:
                return undefined;
        }
    }

    private readDiamondBounds(coords: string): Bounds | undefined {
        const values = coords.trim().split(/[\s,L]+/).map(Number);
        if (values.length !== 8 || !values.every(Number.isFinite)) return undefined;
        const points = [0, 2, 4, 6].map(index => ({ x: values[index], y: values[index + 1] }));
        const x = Math.min(...points.map(point => point.x));
        const y = Math.min(...points.map(point => point.y));
        const width = Math.max(...points.map(point => point.x)) - x;
        const height = Math.max(...points.map(point => point.y)) - y;
        if (width <= 0 || height <= 0) return undefined;

        const centerX = x + width / 2;
        const centerY = y + height / 2;
        const tips = [{ x: centerX, y }, { x: x + width, y: centerY }, { x: centerX, y: y + height }, { x, y: centerY }];
        const isDiamond = tips.every(tip => points.some(point => Math.abs(point.x - tip.x) < 1e-6 && Math.abs(point.y - tip.y) < 1e-6));
        return isDiamond ? { x, y, width, height } : undefined;
    }
}
