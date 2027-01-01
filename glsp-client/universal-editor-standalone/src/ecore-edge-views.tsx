/**
 * @author Abigail Sotomayor <s205720@dtu.dk>
 */
/** @jsx svg */
import { EditorContextService, GEdge, PolylineEdgeView, RenderingContext } from '@eclipse-glsp/client';
import { IActionDispatcher, on, setAttr, svg, TYPES } from '@eclipse-glsp/sprotty';
import type { Point } from '@eclipse-glsp/sprotty';
import { inject, injectable } from 'inversify';
import { VNode } from 'snabbdom';
import type { EcoreInstanceEdge } from './metamodel-diagram-module';
import { dragInstanceRoute, getRouteCorners, getSegmentDragAxis } from './instance-edge-routing';
import { InstanceRouteKeys } from './instance-route-keys';

interface EdgeShapeStyle {
    stroke?: string;
    strokeWidth?: number;
    dashArray?: string;
    fill?: string;
}

/**
 * Custom view that renders Ecore edges with proper styling and markers
 */
@injectable()
export class EcoreEdgeView extends PolylineEdgeView {
    @inject(TYPES.IActionDispatcher) protected dispatcher: IActionDispatcher;
    @inject(EditorContextService) protected editor: EditorContextService;
    @inject(InstanceRouteKeys) protected routeKeys: InstanceRouteKeys;

    override render(edge: GEdge, context: RenderingContext, args?: any): VNode | undefined {
        const vnode = super.render(edge, context, args);

        if (vnode?.data) {
            const cssClasses = (edge as any).cssClasses || [];
            cssClasses.forEach((cssClass: string) => {
                vnode.data!.class = vnode.data!.class || {};
                vnode.data!.class[cssClass] = true;
            });
            
            if (edge.type === 'edge:instance') {
                vnode.data!.attrs = vnode.data!.attrs || {};
                vnode.data!.attrs['data-edge-type'] = 'instance';
                const instanceId = (edge as EcoreInstanceEdge).args?.instanceId;
                if (typeof instanceId === 'string') vnode.data!.attrs['data-instance-id'] = instanceId;
                if (context.targetKind === 'main' && !this.editor.isReadonly) {
                    setAttr(vnode, 'data-route-edge-id', edge.id);
                    setAttr(vnode, 'tabindex', -1);
                    on(vnode, 'click', event => this.routeKeys.focusLine(event as MouseEvent));
                }
            }
        }

        return vnode;
    }

    protected override renderLine(edge: GEdge, segments: Point[], context: RenderingContext, args?: any): VNode {
        if (edge.type === 'edge:instance') {
            const shapeConfig = (edge as any).shapeConfig as { type?: string; svgContent?: string } | undefined;
            if (shapeConfig?.type === 'custom-svg' && shapeConfig.svgContent) {
                return <g />;
            }
        }

        const firstPoint = segments[0];
        let path = `M ${firstPoint.x},${firstPoint.y}`;
        for (let i = 1; i < segments.length; i++) {
            const p = segments[i];
            path += ` L ${p.x},${p.y}`;
        }

        const attrs: any = { d: path, fill: 'none' };

        if (edge.type === 'edge:instance') {
            attrs['data-route-line'] = '';
            const style = this.getEdgeShapeStyle(edge);
            const stroke = style.stroke || '#444';
            const strokeWidth = style.strokeWidth !== undefined ? style.strokeWidth : 2;
            const dashArray = style.dashArray || 'none';
            attrs.stroke = stroke;
            attrs['stroke-width'] = String(strokeWidth);
            if (style.dashArray) {
                attrs['stroke-dasharray'] = style.dashArray;
            }
            attrs.style = {
                '--instance-edge-stroke': stroke,
                '--instance-edge-stroke-width': `${strokeWidth}px`,
                '--instance-edge-dasharray': dashArray
            };
        }

        return <path {...attrs} />;
    }

    protected override renderAdditionals(edge: GEdge, segments: Point[], context: RenderingContext): VNode[] {
        const additionals: VNode[] = [];
        const type = edge.type ?? '';
        
        const shapeStyle = type === 'edge:instance' ? this.getEdgeShapeStyle(edge) : {};

        if (segments.length >= 2) {
            const config = (edge as GEdge & { shapeConfig?: { startMarker?: 'circle' } }).shapeConfig;
            if (type === 'edge:instance' && config?.startMarker === 'circle') {
                const start = segments[0];
                additionals.push(<circle cx={start.x} cy={start.y} r={4}
                    fill={shapeStyle.fill ?? '#fff'} stroke={shapeStyle.stroke ?? '#444'}
                    stroke-width={shapeStyle.strokeWidth ?? 2} pointer-events="none" />);
            }

            if (type !== 'edge:ecore-containment') {
                const tail = segments[segments.length - 2];
                const tip = segments[segments.length - 1];
                const head = this.createArrowForEdge(edge, tail, tip, 'end', shapeStyle);
                if (head) {
                    additionals.push(head);
                }
            }

            if (type === 'edge:ecore-containment') {
                const startTip = segments[0];
                const startTail = segments[1] ?? startTip;
                const startArrow = this.createArrowForEdge(edge, startTail, startTip, 'start', shapeStyle);
                if (startArrow) {
                    additionals.push(startArrow);
                }
            }
        }
        if (type === 'edge:instance' && context.targetKind === 'main' && !this.editor.isReadonly) {
            if (segments.length >= 2 && (edge as any).shapeConfig?.type !== 'custom-svg') {
                const zoom = Math.max(0.01, Number((edge.root as { zoom?: number }).zoom) || 1);
                const hitArea = this.renderRouteHitArea(segments, 8 / zoom);
                if (hitArea) additionals.push(hitArea);
            }
            if (edge.selected) additionals.push(...this.renderInstanceRouteHandles(edge as EcoreInstanceEdge, segments));
        }

        return additionals;
    }

    private renderRouteHitArea(segments: Point[], inset: number): VNode | undefined {
        const points = [...segments];
        const trim = (): void => {
            let remaining = inset;
            while (points.length > 1) {
                const from = points[0];
                const to = points[1];
                const length = Math.hypot(to.x - from.x, to.y - from.y);
                if (length > remaining) {
                    points[0] = { x: from.x + (to.x - from.x) * remaining / length, y: from.y + (to.y - from.y) * remaining / length };
                    break;
                }
                points.shift();
                remaining -= length;
            }
        };
        // Leave the connection points and small endpoint shapes easy to select.
        trim();
        points.reverse();
        trim();
        if (points.length < 2) return undefined;
        const path = points.reverse().map(({ x, y }, index) => `${index === 0 ? 'M' : 'L'} ${x},${y}`).join(' ');
        return <path class-instance-route-hit={true} data-route-line="" d={path} />;
    }

    private renderInstanceRouteHandles(edge: EcoreInstanceEdge, segments: Point[]): VNode[] {
        const points = getRouteCorners(segments);
        const zoom = Math.max(0.01, Number((edge.root as { zoom?: number }).zoom) || 1);
        const handles: VNode[] = [];
        for (let index = 0; index < points.length - 1; index++) {
            const from = points[index];
            const to = points[index + 1];
            const axis = getSegmentDragAxis(from, to);
            if (!axis || Math.hypot(to.x - from.x, to.y - from.y) * zoom < 14) continue;
            const point = { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 };
            const handle = <circle key={`segment-${index}`} class-instance-route-handle={true} cx={point.x} cy={point.y} r={5 / zoom}>
                <title>Drag to move the segment. Press Enter to add a break.</title>
            </circle>;
            setAttr(handle, 'data-route-segment', axis);
            setAttr(handle, 'tabindex', 0);
            setAttr(handle, 'aria-label', 'Arrow segment. Press Enter to add a break.');
            on(handle, 'pointerdown', event => {
                if ((event as PointerEvent).button !== 0) return;
                (event.target as SVGElement).focus({ preventScroll: true });
                dragInstanceRoute(event as PointerEvent, edge, points, index, axis, this.dispatcher);
            });
            handles.push(handle);
        }
        for (const point of points.slice(1, -1)) {
            const index = point.pointIndex;
            if (index === undefined || edge.previewBends) continue;
            const halfSize = 4 / zoom;
            const handle = <rect key={`break-${index}`} class-instance-route-break={true}
                x={point.x - halfSize} y={point.y - halfSize} width={2 * halfSize} height={2 * halfSize}>
                <title>Press Delete or Backspace to remove this break.</title>
            </rect>;
            setAttr(handle, 'data-route-break', index);
            setAttr(handle, 'tabindex', 0);
            setAttr(handle, 'aria-label', 'Arrow break. Press Delete or Backspace to remove.');
            on(handle, 'pointerdown', event => {
                if ((event as PointerEvent).button !== 0) return;
                event.preventDefault();
                event.stopPropagation();
                (event.target as SVGElement).focus({ preventScroll: true });
            });
            const focusHandle = (vnode: VNode): void =>
                this.routeKeys.focusNewBreak(vnode.elm as SVGElement, edge.id, index, point);
            handle.data ??= {};
            handle.data.hook = { insert: focusHandle, postpatch: (_: VNode, vnode: VNode) => focusHandle(vnode) };
            handles.push(handle);
        }
        return handles;
    }

    private createArrowForEdge(edge: GEdge, from: Point, to: Point, direction: 'start' | 'end', style: EdgeShapeStyle = {}): VNode | undefined {
        const type = edge.type ?? '';
        
        if (type === 'edge:instance') {
            const shapeConfig = (edge as any).shapeConfig as { 
                type?: string; 
                width?: number; 
                height?: number;
                arrowType?: 'filled-triangle' | 'open-triangle' | 'open-arrow' | 'diamond' | 'none';
                svgContent?: string;
            } | undefined;
            const shapeType = shapeConfig?.type;
            const arrowType = shapeConfig?.arrowType;
            
            if (shapeType === 'custom-svg' && shapeConfig?.svgContent) {
                return this.createCustomSvgMarker(to, shapeConfig);
            }
            
            const arrowLength = shapeConfig?.width ? Math.max(10, shapeConfig.width * 0.3) : 14;
            const arrowWidth = shapeConfig?.height ? Math.max(3, shapeConfig.height * 0.2) : 5;
            
            if (shapeType === 'arrow' && arrowType) {
                switch (arrowType) {
                    case 'filled-triangle':
                        return this.createFilledTriangle(from, to, type, direction, style, arrowLength, arrowWidth);
                    case 'open-triangle':
                        return this.createOpenTriangle(from, to, type, direction, style, arrowLength, arrowWidth);
                    case 'open-arrow':
                        return this.createOpenArrow(from, to, type, direction, style, arrowLength, arrowWidth);
                    case 'diamond':
                        return this.createDiamond(from, to, type, direction, style, arrowLength, arrowWidth);
                    case 'none':
                        return undefined; // No arrow, just the line
                    default:
                        return this.createFilledTriangle(from, to, type, direction, style, arrowLength, arrowWidth);
                }
            }
            
            if (shapeType === 'arrow') {
                return this.createFilledTriangle(from, to, type, direction, style, arrowLength, arrowWidth);
            }
            
            return undefined;
        }
        
        switch (type) {
            case 'edge:ecore-inheritance':
                return this.createOpenTriangle(from, to, type, direction, {}, 16, 6);
            case 'edge:ecore-containment':
                return this.createDiamond(from, to, type, direction, {}, 16, 6);
            case 'edge:ecore-bidirectional':
                return undefined;
            case 'edge:ecore-reference':
                return this.createOpenArrow(from, to, type, direction, {}, 14, 5);
            default:
                return this.createFilledTriangle(from, to, type, direction, {}, 11, 5);
        }
    }

    private createFilledTriangle(from: Point, to: Point, type: string, direction: 'start' | 'end', style: EdgeShapeStyle, length: number, halfWidth: number): VNode | undefined {
        const geometry = this.computeArrowGeometry(from, to, length, halfWidth);
        if (!geometry) {
            return undefined;
        }
        const { tip, baseLeft, baseRight } = geometry;
        const points = `${tip.x},${tip.y} ${baseLeft.x},${baseLeft.y} ${baseRight.x},${baseRight.y}`;
        const attrs: any = {
            'data-direction': direction,
            points: points,
            'pointer-events': "none",
            'stroke-linejoin': "round"
        };
        
        if (type === 'edge:instance') {
            const stroke = style.stroke || '#444';
            const fill = style.fill || stroke || '#444';
            const strokeWidth = style.strokeWidth !== undefined ? style.strokeWidth : 2;
            
            attrs.stroke = stroke;
            attrs.fill = fill;
            attrs['stroke-width'] = String(strokeWidth);
            attrs.style = {
                '--instance-edge-stroke': stroke,
                '--instance-edge-fill': fill,
                '--instance-edge-stroke-width': strokeWidth + 'px'
            };
        } else {
            attrs['class-edge-arrow'] = true;
            attrs['class-edge-arrow-reference'] = type === 'edge:ecore-reference';
            attrs.fill = style.fill || style.stroke || 'currentColor';
            if (style.stroke) {
                attrs.stroke = style.stroke;
            }
            if (style.strokeWidth !== undefined) {
                attrs['stroke-width'] = String(style.strokeWidth);
            }
        }
        
        return <polygon {...attrs} />;
    }

    private createOpenTriangle(from: Point, to: Point, type: string, direction: 'start' | 'end', style: EdgeShapeStyle, length = 16, halfWidth = 6): VNode | undefined {
        const geometry = this.computeArrowGeometry(from, to, length, halfWidth);
        if (!geometry) {
            return undefined;
        }
        const { tip, baseLeft, baseRight } = geometry;
        const d = `M ${baseLeft.x},${baseLeft.y} L ${tip.x},${tip.y} L ${baseRight.x},${baseRight.y} Z`;
        const attrs: any = {
            'data-direction': direction,
            d: d,
            fill: "none",
            'pointer-events': "none",
            'stroke-linejoin': "round"
        };
        
        if (type === 'edge:instance') {
            const stroke = style.stroke || '#444';
            const strokeWidth = style.strokeWidth !== undefined ? style.strokeWidth : 2;
            
            attrs.stroke = stroke;
            attrs['stroke-width'] = String(strokeWidth);
            attrs.style = {
                '--instance-edge-stroke': stroke,
                '--instance-edge-stroke-width': strokeWidth + 'px'
            };
        } else {
            attrs['class-edge-arrow'] = true;
            attrs['class-edge-arrow-inheritance'] = type === 'edge:ecore-inheritance';
        }
        
        return <path {...attrs} />;
    }

    private createDiamond(from: Point, to: Point, type: string, direction: 'start' | 'end', style: EdgeShapeStyle, length = 16, halfWidth = 6): VNode | undefined {
        const geometry = this.computeArrowGeometry(from, to, length, halfWidth);
        if (!geometry) {
            return undefined;
        }
        const { tip, midLeft, tail, midRight } = geometry;
        const points = `${tip.x},${tip.y} ${midLeft.x},${midLeft.y} ${tail.x},${tail.y} ${midRight.x},${midRight.y}`;
        const attrs: any = {
            'data-direction': direction,
            points: points,
            'pointer-events': "none",
            'stroke-linejoin': "round"
        };
        
        if (type === 'edge:instance') {
            const stroke = style.stroke || '#444';
            const fill = style.fill || stroke || '#444';
            const strokeWidth = style.strokeWidth !== undefined ? style.strokeWidth : 2;
            
            attrs.stroke = stroke;
            attrs.fill = fill;
            attrs['stroke-width'] = String(strokeWidth);
            attrs.style = {
                '--instance-edge-stroke': stroke,
                '--instance-edge-fill': fill,
                '--instance-edge-stroke-width': strokeWidth + 'px'
            };
        } else {
            attrs['class-edge-arrow'] = true;
            attrs['class-edge-arrow-containment'] = type === 'edge:ecore-containment';
        }
        
        return <polygon {...attrs} />;
    }

    private createOpenArrow(from: Point, to: Point, type: string, direction: 'start' | 'end', style: EdgeShapeStyle, length = 14, halfWidth = 5): VNode | undefined {
        const geometry = this.computeArrowGeometry(from, to, length, halfWidth);
        if (!geometry) {
            return undefined;
        }
        const { tip, baseLeft, baseRight } = geometry;
        const d = `M ${baseLeft.x},${baseLeft.y} L ${tip.x},${tip.y} M ${baseRight.x},${baseRight.y} L ${tip.x},${tip.y}`;
        const attrs: any = {
            'data-direction': direction,
            d: d,
            fill: "none",
            'pointer-events': "none",
            'stroke-linejoin': "round",
            'stroke-linecap': "round"
        };
        
        if (type === 'edge:instance') {
            const stroke = style.stroke || '#444';
            const strokeWidth = style.strokeWidth !== undefined ? style.strokeWidth : 2;
            const dashArray = style.dashArray || 'none';
            
            attrs.stroke = stroke;
            attrs['stroke-width'] = String(strokeWidth);
            if (style.dashArray) {
                attrs['stroke-dasharray'] = dashArray;
            }
            attrs.style = {
                '--instance-edge-stroke': stroke,
                '--instance-edge-stroke-width': strokeWidth + 'px',
                '--instance-edge-dasharray': dashArray
            };
        } else {
            attrs['class-edge-arrow'] = true;
            attrs['class-edge-arrow-reference'] = type === 'edge:ecore-reference';
        }
        
        return <path {...attrs} />;
    }

   
    private createCustomSvgMarker(
        tip: Point,
        shapeConfig: { svgContent?: string; width?: number; height?: number }
    ): VNode | undefined {
        if (!shapeConfig.svgContent) {
            return undefined;
        }

        try {
            const parser = new DOMParser();
            const svgDoc = parser.parseFromString(shapeConfig.svgContent, 'image/svg+xml');
            const parseError = svgDoc.querySelector('parsererror');
            if (parseError) {
                return undefined;
            }

            const sourceSvg = svgDoc.querySelector('svg');
            if (!sourceSvg) {
                return undefined;
            }

            const width = shapeConfig.width && shapeConfig.width > 0 ? shapeConfig.width : 24;
            const height = shapeConfig.height && shapeConfig.height > 0 ? shapeConfig.height : 24;

            let viewBox = sourceSvg.getAttribute('viewBox');
            if (!viewBox) {
                const svgWidth = sourceSvg.getAttribute('width');
                const svgHeight = sourceSvg.getAttribute('height');
                if (svgWidth && svgHeight) {
                    const w = parseFloat(svgWidth.replace('px', '').replace('pt', '').trim());
                    const h = parseFloat(svgHeight.replace('px', '').replace('pt', '').trim());
                    if (w > 0 && h > 0) {
                        viewBox = `0 0 ${w} ${h}`;
                    }
                }
                if (!viewBox) {
                    viewBox = `0 0 ${width} ${height}`;
                }
            }

            const svgElement = sourceSvg.cloneNode(true) as SVGSVGElement;
            svgElement.removeAttribute('width');
            svgElement.removeAttribute('height');
            svgElement.setAttribute('viewBox', viewBox);
            svgElement.setAttribute('width', width.toString());
            svgElement.setAttribute('height', height.toString());
            svgElement.setAttribute('preserveAspectRatio', 'xMidYMid meet');

            const svgString = new XMLSerializer().serializeToString(svgElement);
            const encodedSvg = encodeURIComponent(svgString);
            const dataUri = `data:image/svg+xml,${encodedSvg}`;

            const x = tip.x - width / 2;
            const y = tip.y - height / 2;

            return (
                <image
                    href={dataUri}
                    x={x}
                    y={y}
                    width={width}
                    height={height}
                    preserveAspectRatio="xMidYMid meet"
                    pointer-events="none"
                />
            );
        } catch {
            return undefined;
        }
    }

    private computeArrowGeometry(from: Point, to: Point, length: number, halfWidth: number):
        | { tip: Point; baseLeft: Point; baseRight: Point; midLeft: Point; midRight: Point; tail: Point }
        | undefined {
        const dx = to.x - from.x;
        const dy = to.y - from.y;
        const distance = Math.hypot(dx, dy);
        if (distance < 0.0001) {
            return undefined;
        }
        const ux = dx / distance;
        const uy = dy / distance;
        const tip: Point = { x: to.x, y: to.y };
        const tail: Point = { x: tip.x - ux * length, y: tip.y - uy * length };
        const midPointX = tip.x - ux * (length / 2);
        const midPointY = tip.y - uy * (length / 2);
        const offsetX = -uy * halfWidth;
        const offsetY = ux * halfWidth;

        const baseLeft: Point = { x: tail.x + offsetX, y: tail.y + offsetY };
        const baseRight: Point = { x: tail.x - offsetX, y: tail.y - offsetY };
        const midLeft: Point = { x: midPointX + offsetX, y: midPointY + offsetY };
        const midRight: Point = { x: midPointX - offsetX, y: midPointY - offsetY };

        return {
            tip,
            baseLeft,
            baseRight,
            midLeft,
            midRight,
            tail
        };
    }

    private getEdgeShapeStyle(edge: GEdge): EdgeShapeStyle {
        const config = (edge as any).shapeConfig as { color?: string; fillColor?: string; lineThickness?: number; lineStyle?: string } | undefined;
        if (!config) {
            return {};
        }
        return {
            stroke: config.color,
            fill: config.fillColor,
            strokeWidth: config.lineThickness,
            dashArray: this.resolveDashArray(config.lineStyle)
        };
    }

    private resolveDashArray(lineStyle?: string): string | undefined {
        if (!lineStyle) {
            return undefined;
        }
        if (lineStyle === 'dashed') {
            return '5,5';
        }
        if (lineStyle === 'dotted') {
            return '2,2';
        }
        return undefined;
    }
}

