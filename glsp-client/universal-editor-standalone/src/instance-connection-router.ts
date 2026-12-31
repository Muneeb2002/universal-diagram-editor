import { GLSPManhattanEdgeRouter } from '@eclipse-glsp/client';
import {
    Bounds, GConnectableElement, GRoutableElement, Point, RoutedPoint, translateBounds
} from '@eclipse-glsp/sprotty';
import { injectable } from 'inversify';
import { getCompositeSize } from './composite-resize';
import { ConnectionSide, getConnectionPointFrame, getConnectionSide, readConnectionPoints, resolveConnectionPoint } from './connection-points';
import type { EcoreInstanceEdge, EcoreInstanceNode } from './metamodel-diagram-module';

interface Endpoint {
    anchor: Point;
    bounds: Bounds;
    side: ConnectionSide;
    pinned: boolean;
}

@injectable()
export class InstanceConnectionRouter extends GLSPManhattanEdgeRouter {
    override route(edge: GRoutableElement): RoutedPoint[] {
        const route = super.route(edge);
        const { source, target } = edge;
        if (edge.type !== 'edge:instance' || !source || !target || route.length < 2) return route;

        const args = (edge as EcoreInstanceEdge).args;
        const starts = this.getEndpoints(edge, source, route[0], route[1], args?.sourcePortX, args?.sourcePortY);
        const ends = this.getEndpoints(edge, target, route[route.length - 1], route[route.length - 2], args?.targetPortX, args?.targetPortY);
        if (!starts[0].pinned && !ends[0].pinned) return route;

        const closest = (points: Endpoint[], reference: Point): Endpoint => points.reduce((nearest, point) =>
            Point.euclideanDistance(point.anchor, reference) < Point.euclideanDistance(nearest.anchor, reference) ? point : nearest
        );
        let start = closest(starts, edge.routingPoints.length ? route[1] : source === target ? route[0] : Bounds.center(ends[0].bounds));
        let end = closest(ends, edge.routingPoints.length
            ? route[route.length - 2]
            : source === target ? route[route.length - 1] : Bounds.center(starts[0].bounds)
        );
        if (starts[0].pinned && ends[0].pinned && !edge.routingPoints.length && source !== target) {
            // Choose the closest pair so long participant pools can use separate ports
            // without pulling the narrower endpoints toward the center of the pool.
            let distance = Point.euclideanDistance(start.anchor, end.anchor);
            for (const candidate of starts) {
                const match = closest(ends, candidate.anchor);
                const length = Point.euclideanDistance(candidate.anchor, match.anchor);
                if (length < distance) {
                    start = candidate;
                    end = match;
                    distance = length;
                }
            }
        }

        const clearance = this.getOptions(edge).standardDistance / 2;
        const obstacles = [start.bounds, end.bounds];
        const waypoints = edge.routingPoints.length || source === target ? route.slice(1, -1) : [];
        const guides = [this.getExit(start, clearance), ...waypoints, this.getExit(end, clearance)];
        const points: RoutedPoint[] = [{ ...start.anchor, kind: 'source' }];
        const append = (point: Point, pointIndex?: number): void => {
            if (!Point.equals(points[points.length - 1], point)) points.push({ ...point, kind: 'linear', pointIndex });
        };
        append(guides[0]);
        for (let index = 1; index < guides.length; index++) {
            const guide = guides[index];
            this.connect(guides[index - 1], guide, obstacles, clearance).forEach(point => append(point));
            append(guide, 'pointIndex' in guide ? guide.pointIndex as number | undefined : undefined);
        }
        if (points.length > 1 && Point.equals(points[points.length - 1], end.anchor)) points.pop();
        return [...points, { ...end.anchor, kind: 'target' }];
    }

    private getEndpoints(
        edge: GRoutableElement, element: GConnectableElement, anchor: Point, neighbor: Point,
        portX?: number, portY?: number
    ): Endpoint[] {
        const bounds = translateBounds(element.bounds, element.parent, edge.parent);
        const direction = Point.subtract(neighbor, anchor);
        const defaultSide: ConnectionSide = Math.abs(direction.x) >= Math.abs(direction.y)
            ? direction.x >= 0 ? 'right' : 'left'
            : direction.y >= 0 ? 'bottom' : 'top';
        const shape = element.type === 'ecore:instance' ? (element as EcoreInstanceNode).shapeConfig : undefined;
        const points = readConnectionPoints(shape?.connectionPoints);
        if (!shape || !points) return [{ anchor, bounds, side: defaultSide, pinned: false }];

        const size = getCompositeSize(element as EcoreInstanceNode, shape);
        const localFrame = getConnectionPointFrame(shape, size);
        const frame = { ...localFrame, x: bounds.x + localFrame.x, y: bounds.y + localFrame.y };
        const selected = points.find(point => point.x === portX && point.y === portY);
        return (selected ? [selected] : points).map(point => {
            const pin = resolveConnectionPoint(point, frame);
            const side = getConnectionSide(pin, frame, selected ? 'right' : defaultSide);
            return { anchor: pin, bounds, side, pinned: true };
        });
    }

    private getExit({ anchor, bounds, side }: Endpoint, clearance: number): Point {
        switch (side) {
            case 'left': return { x: Math.min(anchor.x, bounds.x) - clearance, y: anchor.y };
            case 'right': return { x: Math.max(anchor.x, bounds.x + bounds.width) + clearance, y: anchor.y };
            case 'top': return { x: anchor.x, y: Math.min(anchor.y, bounds.y) - clearance };
            case 'bottom': return { x: anchor.x, y: Math.max(anchor.y, bounds.y + bounds.height) + clearance };
        }
    }

    private connect(from: Point, to: Point, obstacles: Bounds[], clearance: number): Point[] {
        const xLanes = [
            from.x, to.x, (from.x + to.x) / 2,
            ...obstacles.flatMap(bounds => [bounds.x - clearance, bounds.x + bounds.width + clearance])
        ];
        const yLanes = [
            from.y, to.y, (from.y + to.y) / 2,
            ...obstacles.flatMap(bounds => [bounds.y - clearance, bounds.y + bounds.height + clearance])
        ];
        const paths = [
            ...xLanes.map(x => [{ x, y: from.y }, { x, y: to.y }]),
            ...yLanes.map(y => [{ x: from.x, y }, { x: to.x, y }])
        ];
        let best: Point[] = [];
        let fewestCrossings = Infinity;
        let shortest = Infinity;
        for (const corners of paths) {
            const route = [from, ...corners, to];
            let crossings = 0;
            let length = 0;
            for (let index = 1; index < route.length; index++) {
                const a = route[index - 1];
                const b = route[index];
                crossings += obstacles.filter(bounds => this.crosses(a, b, bounds)).length;
                length += Math.abs(b.x - a.x) + Math.abs(b.y - a.y);
            }
            if (crossings < fewestCrossings || (crossings === fewestCrossings && length < shortest)) {
                best = corners;
                fewestCrossings = crossings;
                shortest = length;
            }
        }
        return best;
    }

    private crosses(a: Point, b: Point, bounds: Bounds): boolean {
        const right = bounds.x + bounds.width;
        const bottom = bounds.y + bounds.height;
        if (a.x === b.x) {
            return a.x > bounds.x && a.x < right && Math.max(a.y, b.y) > bounds.y && Math.min(a.y, b.y) < bottom && a.y !== b.y;
        }
        return a.y > bounds.y && a.y < bottom && Math.max(a.x, b.x) > bounds.x && Math.min(a.x, b.x) < right;
    }
}
