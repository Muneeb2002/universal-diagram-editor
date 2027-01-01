import { GLSPManhattanEdgeRouter } from '@eclipse-glsp/client';
import {
    Bounds, GConnectableElement, GModelRoot, GRoutableElement, Point, RoutedPoint, translateBounds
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

type RouteInput = string | number | undefined;

@injectable()
export class InstanceConnectionRouter extends GLSPManhattanEdgeRouter {
    private readonly routes = new Map<string, { inputs: RouteInput[]; points: RoutedPoint[] }>();
    private currentRoot?: GModelRoot;

    override createRoutingHandles(edge: GRoutableElement): void {
        // Instance edges expose one drag handle per visible segment in their view.
        if (edge.type !== 'edge:instance') super.createRoutingHandles(edge);
    }

    override route(edge: GRoutableElement): RoutedPoint[] {
        const { source, target } = edge;
        if (edge.type !== 'edge:instance' || !source || !target) return super.route(edge);

        const root = edge.root;
        if (this.currentRoot !== root) {
            this.currentRoot = root;
            for (const id of this.routes.keys()) {
                if (!root.index.getById(id)) this.routes.delete(id);
            }
        }

        const args = (edge as EcoreInstanceEdge).args;
        const bends = (edge as EcoreInstanceEdge).previewBends ?? edge.routingPoints;
        const sourceBounds = translateBounds(source.bounds, source.parent, edge.parent);
        const targetBounds = translateBounds(target.bounds, target.parent, edge.parent);
        // Diagram-space bounds include movement of any containing shape. The viewport and
        // the positions of unrelated shapes have no effect on a route.
        const inputs = [
            ...this.getEndpointInputs(source, sourceBounds), ...this.getEndpointInputs(target, targetBounds),
            edge.sourceAnchorCorrection, edge.targetAnchorCorrection, this.getSelfEdgeIndex(edge),
            args?.sourcePortX, args?.sourcePortY, args?.targetPortX, args?.targetPortY,
            ...bends.flatMap(({ x, y }) => [x, y])
        ];
        const cached = this.routes.get(edge.id);
        if (cached?.inputs.length === inputs.length && cached.inputs.every((value, index) => value === inputs[index])) {
            return cached.points.slice();
        }

        const points = this.routeInstance(edge, source, target, sourceBounds, targetBounds, bends);
        this.routes.set(edge.id, { inputs, points });
        return points.slice();
    }

    private getEndpointInputs(element: GConnectableElement, bounds: Bounds): RouteInput[] {
        const shape = (element as EcoreInstanceNode).shapeConfig;
        const size = shape && getCompositeSize(element as EcoreInstanceNode, shape);
        const points = shape?.connectionPoints;
        return [
            element.id, element.anchorKind, bounds.x, bounds.y, bounds.width, bounds.height,
            shape?.type, shape?.svgContent, size?.width, size?.height,
            points?.length, ...(Array.isArray(points) ? points.flatMap(point => [point?.x, point?.y]) : [])
        ];
    }

    private routeInstance(
        edge: GRoutableElement, source: GConnectableElement, target: GConnectableElement,
        sourceBounds: Bounds, targetBounds: Bounds, bends: readonly Point[]
    ): RoutedPoint[] {
        const args = (edge as EcoreInstanceEdge).args;
        const firstBend = bends[0];
        const lastBend = bends[bends.length - 1];
        const automatic = firstBend ? [] : super.route(edge);
        if (!firstBend && automatic.length < 2) return automatic;

        const sourceAnchor = firstBend
            ? this.getTranslatedAnchor(source, firstBend, edge.parent, edge, edge.sourceAnchorCorrection) : automatic[0];
        const targetAnchor = lastBend
            ? this.getTranslatedAnchor(target, lastBend, edge.parent, edge, edge.targetAnchorCorrection) : automatic[automatic.length - 1];
        const starts = this.getEndpoints(source, sourceBounds, sourceAnchor, firstBend ?? automatic[1], args?.sourcePortX, args?.sourcePortY);
        const ends = this.getEndpoints(target, targetBounds, targetAnchor, lastBend ?? automatic[automatic.length - 2], args?.targetPortX, args?.targetPortY);
        if (!firstBend && !starts[0].pinned && !ends[0].pinned) return automatic;

        const closest = (points: Endpoint[], reference: Point): Endpoint => points.reduce((nearest, point) =>
            Point.euclideanDistance(point.anchor, reference) < Point.euclideanDistance(nearest.anchor, reference) ? point : nearest
        );
        let start = closest(starts, firstBend ?? (source === target ? sourceAnchor : Bounds.center(ends[0].bounds)));
        let end = closest(ends, lastBend ?? (source === target ? targetAnchor : Bounds.center(starts[0].bounds)));
        if (!firstBend && starts[0].pinned && ends[0].pinned && source !== target) {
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
        const waypoints = firstBend ? bends : source === target ? automatic.slice(1, -1) : [];
        const guides = [
            start.pinned || !firstBend ? this.getExit(start, clearance) : start.anchor,
            ...waypoints,
            end.pinned || !firstBend ? this.getExit(end, clearance) : end.anchor
        ];
        const points: RoutedPoint[] = [{ ...start.anchor, kind: 'source' }];
        const append = (point: Point, pointIndex?: number): void => {
            const last = points[points.length - 1];
            if (!Point.equals(last, point)) points.push({ ...point, kind: 'linear', pointIndex });
            else if (last.kind === 'linear' && pointIndex !== undefined) last.pointIndex = pointIndex;
        };
        append(guides[0]);
        for (let index = 1; index < guides.length; index++) {
            const guide = guides[index];
            this.connect(guides[index - 1], guide, obstacles, clearance).forEach(point => append(point));
            append(guide, firstBend && index < guides.length - 1 ? index - 1 : undefined);
        }
        if (points.length > 1 && Point.equals(points[points.length - 1], end.anchor)) points.pop();
        return [...points, { ...end.anchor, kind: 'target' }];
    }

    private getEndpoints(
        element: GConnectableElement, bounds: Bounds, anchor: Point, neighbor: Point,
        portX?: number, portY?: number
    ): Endpoint[] {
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
        if ((from.x === to.x || from.y === to.y) && obstacles.every(bounds => !this.crosses(from, to, bounds))) return [];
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
