/**
 * @author Abigail Sotomayor <s205720@dtu.dk>
 */
/** @jsx svg */
import { inject, injectable } from 'inversify';
import { VNode } from 'snabbdom';
import {
    GNode,
    ATTR_BBOX_ELEMENT,
    GCompartment,
    Hoverable,
    Selectable,
    RenderingContext,
    RectangularNodeView,
    ShapeView,
    svg,
    setAttr,
    setClass,
    Dimension
    , IActionDispatcher
    , TYPES
    , on
} from '@eclipse-glsp/sprotty';
import { ChangeBoundsOperation } from '@eclipse-glsp/client';
import { SetCompositeComponentAction } from './composite-component-actions';
import {
    getCompositeSize, getLineExtension, getLineGrowthAxis, getVisibleLineHalfLength, getVisualSize, growComponent, resizeLinkedComponents
} from './composite-resize';
import { appliesToComponent, ChildBindingRule } from './child-binding';
import type { ComponentBounds, ResizableComponent } from './composite-resize';
import type { EcoreInstanceNode } from './metamodel-diagram-module';
import { getCircleRadius } from './instance-shape-anchor';
import { getRectangleOutline, RectangleCorner } from './rectangle-corners';
import { getConnectionPointFrame, getConnectionSide, readConnectionPoints, resolveConnectionPoint } from './connection-points';

@injectable()
export class DiagramTextView extends ShapeView {
    render(node: Readonly<GNode & Selectable>, context: RenderingContext): VNode {
        return <g class-diagram-text={true} class-selected={node.selected}>
            <rect class-diagram-text-area={true} x={0} y={0} width={node.bounds.width} height={node.bounds.height} rx={3} />
            {context.renderChildren(node)}
        </g>;
    }
}

interface NodeShapeConfig {
    type: string;
    width: number;
    height: number;
    cornerRadius?: number;
    roundedCorners?: RectangleCorner[];
    resizeHorizontal?: boolean;
    resizeVertical?: boolean;
    childBinding?: 'none' | 'inside' | 'on' | 'both';
    color: string;
    fillColor: string;
    filled?: boolean;
    lineThickness: number;
    lineStyle: 'solid' | 'dashed' | 'dotted';
    svgContent?: string;
    childBindings?: ChildBindingRule[];
    components?: NodeShapeComponent[];
}

interface NodeShapeComponent extends NodeShapeConfig, ResizableComponent {
    id?: string;
}

interface ShapeRenderStyle {
    fill?: string;
    stroke?: string;
    strokeWidth?: number;
    lineStyle?: 'solid' | 'dashed' | 'dotted';
    cornerRadius?: number;
    roundedCorners?: RectangleCorner[];
}


@injectable()
export class EcoreClassNodeView extends RectangularNodeView {
    override render(node: Readonly<GNode & Hoverable & Selectable>, context: RenderingContext): VNode | undefined {
        if (!this.isVisible(node, context)) {
            return undefined;
        }


        const cssClasses = (node as any).cssClasses || [];
        const isAbstract = cssClasses.includes('abstract');
        const isInterface = cssClasses.includes('interface');
        const nodeWidth = Math.max(0, node.size.width);
        const nodeHeight = Math.max(0, node.size.height);

        const compartments = node.children?.filter(child => child.type?.startsWith('comp:')) || [];
        let separatorLines: VNode[] = [];

        if (compartments.length > 1) {
            let currentY = 0;
            for (let i = 0; i < compartments.length - 1; i++) {
                const compartment = compartments[i];
                const compartmentHeight = (compartment as any).size?.height || 30;
                currentY += compartmentHeight;

                separatorLines.push(
                    <line
                        class-compartment-separator={true}
                        x1="0"
                        y1={currentY}
                        x2={nodeWidth}
                        y2={currentY}
                    />
                );
            }
        }

        const vnode = (
            <g class-node={true} class-ecore-class={true} class-abstract={isAbstract} class-interface={isInterface}>
                <rect
                    class-sprotty-node={true}
                    class-selected={node.selected}
                    class-mouseover={node.hoverFeedback}
                    x="0"
                    y="0"
                    width={nodeWidth}
                    height={nodeHeight}
                    rx="5"
                    ry="5"
                />
                {context.renderChildren(node)}
                {separatorLines}
            </g>
        );

        setAttr(vnode, 'data-svg-metadata-type', node.type);
        setClass(vnode, 'ecore-class', true);
        if (isAbstract) {
            setClass(vnode, 'abstract', true);
        }
        if (isInterface) {
            setClass(vnode, 'interface', true);
        }
        return vnode;
    }
}


@injectable()
export class EcoreDataTypeNodeView extends RectangularNodeView {
    override render(node: Readonly<GNode & Hoverable & Selectable>, context: RenderingContext): VNode | undefined {
        if (!this.isVisible(node, context)) {
            return undefined;
        }

        const vnode = (
            <g class-node={true} class-ecore-datatype={true}>
                <rect
                    class-sprotty-node={true}
                    class-selected={node.selected}
                    class-mouseover={node.hoverFeedback}
                    x="0"
                    y="0"
                    width={Math.max(0, node.size.width)}
                    height={Math.max(0, node.size.height)}
                    rx="3"
                    ry="3"
                />
                {context.renderChildren(node)}
            </g>
        );

        setAttr(vnode, 'data-svg-metadata-type', node.type);
        setClass(vnode, 'ecore-datatype', true);
        return vnode;
    }
}


@injectable()
export class EcoreEnumNodeView extends RectangularNodeView {
    override render(node: Readonly<GNode & Hoverable & Selectable>, context: RenderingContext): VNode | undefined {
        if (!this.isVisible(node, context)) {
            return undefined;
        }

        const vnode = (
            <g class-node={true} class-ecore-enum={true}>
                <rect
                    class-sprotty-node={true}
                    class-selected={node.selected}
                    class-mouseover={node.hoverFeedback}
                    x="0"
                    y="0"
                    width={Math.max(0, node.size.width)}
                    height={Math.max(0, node.size.height)}
                    rx="8"
                    ry="8"
                />
                {context.renderChildren(node)}
            </g>
        );

        setAttr(vnode, 'data-svg-metadata-type', node.type);
        setClass(vnode, 'ecore-enum', true);
        return vnode;
    }
}

@injectable()
export class EcoreInstanceNodeView extends RectangularNodeView {
    @inject(TYPES.IActionDispatcher) protected actionDispatcher: IActionDispatcher;
    private readonly svgImages = new Map<string, string | undefined>();

    override render(node: Readonly<EcoreInstanceNode & Hoverable & Selectable>, context: RenderingContext): VNode | undefined {
        if (!this.isVisible(node, context)) {
            return undefined;
        }
        if (!node.selected && (node as any).selectedComponentIndex !== undefined) {
            (node as any).selectedComponentIndex = -1;
        }

        const cssClasses = (node as any).cssClasses || [];
        const shapeConfig = this.getShapeConfig(node);
        const cssShapeClass = cssClasses.find((cls: string) => cls.startsWith('shape-'));

        const customSize = (node as any).customSize ?? shapeConfig ?? { width: 0, height: 0 };
        const size = getCompositeSize(node, customSize);
        const { width: nodeWidth, height: nodeHeight } = shapeConfig?.type === 'composite'
            ? this.getCompositePreviewSize(node, shapeConfig, size) : size;

        let shapeType = shapeConfig?.type;
        if (!shapeType && cssShapeClass) {
            shapeType = cssShapeClass.replace('shape-', '');
        }

        const shapeStyle = this.getShapeRenderStyle(shapeConfig);

        let shapeElement: VNode;
        switch (shapeType) {
            case 'circle':
                shapeElement = this.renderCircle(node, nodeWidth, nodeHeight, shapeStyle);
                break;
            case 'arrow':
                shapeElement = this.renderArrow(node, nodeWidth, nodeHeight, shapeStyle);
                break;
            case 'line':
                shapeElement = this.renderLine(node, nodeWidth, nodeHeight, shapeStyle);
                break;
            case 'custom-svg':
                shapeElement = this.renderCustomSvg(node, nodeWidth, nodeHeight, shapeConfig);
                break;
            case 'composite':
                shapeElement = this.renderComposite(node, nodeWidth, nodeHeight, shapeConfig);
                break;
            default:
                shapeElement = this.renderRectangle(node, nodeWidth, nodeHeight, shapeStyle);
                break;
        }

        const hasMapping = cssClasses.includes('color-mapped');
        const showConnectionHandles = context.targetKind === 'main';
        const points = showConnectionHandles ? readConnectionPoints(node.shapeConfig?.connectionPoints) : undefined;
        const connectionFrame = showConnectionHandles && node.shapeConfig
            ? getConnectionPointFrame(node.shapeConfig, { width: nodeWidth, height: nodeHeight })
            : { x: 0, y: 0, width: nodeWidth, height: nodeHeight };
        const zoom = Math.max(0.01, Number((node.root as { zoom?: number }).zoom) || 1);

        const groupAttrs: any = {
            'class-node': true,
            'class-ecore-instance': true
        };

        if (hasMapping && shapeConfig) {
            const fillValue = (shapeConfig.filled === false) ? 'none' : (shapeConfig.fillColor || 'transparent');
            groupAttrs.style = {
                '--instance-node-fill': fillValue,
                '--instance-node-stroke': shapeConfig.color || '#444',
                '--instance-node-stroke-width': (shapeConfig.lineThickness || 2) + 'px'
            };
        } else {
            groupAttrs.style = {
                '--instance-node-fill': 'initial',
                '--instance-node-stroke': 'initial',
                '--instance-node-stroke-width': 'initial'
            };
        }

        const vnode = (
            <g {...groupAttrs}>
                <rect
                    {...{ [ATTR_BBOX_ELEMENT]: '' }}
                    class-instance-bounds={true}
                    width={nodeWidth}
                    height={nodeHeight}
                    fill="none"
                    stroke="none"
                    pointer-events="none"
                />
                {shapeElement}
                {context.renderChildren(node)}
                {context.targetKind === 'main' && (
                    <rect
                        class-instance-container-border={true}
                        x="-3"
                        y="-3"
                        width={nodeWidth + 6}
                        height={nodeHeight + 6}
                        rx="6"
                        ry="6"
                        fill="none"
                        pointer-events="none"
                    />
                )}
                {points?.map(point => {
                    const { x, y } = resolveConnectionPoint(point, connectionFrame);
                    const angles = { left: 180, right: 0, top: -90, bottom: 90 };
                    const angle = angles[getConnectionSide({ x, y }, connectionFrame)];
                    const port = (
                        <g class-instance-connection-port={true} class-selected={node.selected}
                            transform={`translate(${x} ${y}) rotate(${angle}) scale(${1 / zoom})`}>
                            <circle class-instance-connection-point={true} r="4" />
                        </g>
                    );
                    setAttr(port, 'data-port-x', point.x);
                    setAttr(port, 'data-port-y', point.y);
                    return port;
                })}
                {showConnectionHandles && !points && (
                    <g class-instance-connection-port={true} class-selected={node.selected}
                        transform={`translate(${connectionFrame.x + connectionFrame.width} ${connectionFrame.y + connectionFrame.height / 2})`} />
                )}
            </g>
        );

        setAttr(vnode, 'data-svg-metadata-type', node.type);
        if (node.eClassName) setAttr(vnode, 'data-ecore-class-name', node.eClassName);
        setAttr(vnode, 'data-instance-id', node.id);
        setClass(vnode, 'ecore-instance', true);
        return vnode;
    }

    private renderRectangle(node: Readonly<GNode & Hoverable & Selectable>, width: number, height: number, style: ShapeRenderStyle): VNode {
        const cssClasses = (node as any).cssClasses || [];
        const borderClass = cssClasses.find((cls: string) => cls.startsWith('border-'));
        const strokeDasharray = this.resolveDashArray(style.lineStyle, borderClass);
        const { radius, path } = getRectangleOutline(width, height, style.cornerRadius, style.roundedCorners);
        const attrs: any = {
            'class-sprotty-node': true,
            'class-mouseover': node.hoverFeedback && !node.selected,
            strokeDasharray: strokeDasharray
        };

        if (style.fill) {
            attrs.fill = style.fill;
            attrs.style = { '--instance-node-fill': style.fill };
        }
        if (style.stroke) {
            attrs.stroke = style.stroke;
            attrs.style = attrs.style || {};
            attrs.style['--instance-node-stroke'] = style.stroke;
        }
        if (style.strokeWidth !== undefined) {
            attrs.strokeWidth = style.strokeWidth;
            attrs.style = attrs.style || {};
            attrs.style['--instance-node-stroke-width'] = style.strokeWidth + 'px';
        }

        return path ? <path {...attrs} d={path} /> : <rect {...attrs} x={0} y={0} width={width} height={height} rx={radius} ry={radius} />;
    }

    private renderCircle(node: Readonly<GNode & Hoverable & Selectable>, width: number, height: number, style: ShapeRenderStyle): VNode {
        const safeWidth = Math.max(1, width);
        const safeHeight = Math.max(1, height);
        const radius = getCircleRadius(safeWidth, safeHeight);
        const centerX = safeWidth / 2;
        const centerY = safeHeight / 2;

        const cssClasses = (node as any).cssClasses || [];
        const borderClass = cssClasses.find((cls: string) => cls.startsWith('border-'));
        const strokeDasharray = this.resolveDashArray(style.lineStyle, borderClass);

        const attrs: any = {
            'class-sprotty-node': true,
            'class-mouseover': node.hoverFeedback && !node.selected,
            cx: centerX,
            cy: centerY,
            r: radius,
            strokeDasharray: strokeDasharray
        };

        let fillValue = style.fill;
        if (fillValue === undefined || fillValue === null || fillValue === '') {
            const nodeShapeConfig = (node as any).shapeConfig;
            if (nodeShapeConfig) {
                const isFilled = nodeShapeConfig.filled !== false;
                fillValue = isFilled ? (nodeShapeConfig.fillColor || 'transparent') : 'none';
            } else {
                fillValue = 'none';
            }
        }
        attrs.fill = fillValue;
        attrs.style = attrs.style || {};
        attrs.style['--instance-node-fill'] = fillValue;
        if (style.stroke) {
            attrs.stroke = style.stroke;
            attrs.style = attrs.style || {};
            attrs.style['--instance-node-stroke'] = style.stroke;
        }
        if (style.strokeWidth !== undefined) {
            attrs.strokeWidth = style.strokeWidth;
            attrs.style = attrs.style || {};
            attrs.style['--instance-node-stroke-width'] = style.strokeWidth + 'px';
        }

        return <circle {...attrs} />;
    }


    private renderArrow(node: Readonly<GNode & Hoverable & Selectable>, width: number, height: number, style: ShapeRenderStyle): VNode {
        const lineY = height / 2;
        const lineStart = width * 0.1;
        const lineEnd = width * 0.8;
        const arrowheadSize = height * 0.3;
        const arrowheadX = lineEnd;
        const arrowheadY = lineY;

        const arrowPath = `M ${lineStart},${lineY} L ${lineEnd},${lineY} M ${arrowheadX},${arrowheadY} L ${arrowheadX - arrowheadSize},${arrowheadY - arrowheadSize / 2} M ${arrowheadX},${arrowheadY} L ${arrowheadX - arrowheadSize},${arrowheadY + arrowheadSize / 2}`;

        const cssClasses = (node as any).cssClasses || [];
        const borderClass = cssClasses.find((cls: string) => cls.startsWith('border-'));
        const strokeDasharray = this.resolveDashArray(style.lineStyle, borderClass);

        return (
            <path
                class-sprotty-node={true}
                class-mouseover={node.hoverFeedback && !node.selected}
                d={arrowPath}
                stroke={style.stroke || 'black'}
                strokeWidth={style.strokeWidth || 3}
                fill="none"
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeDasharray={strokeDasharray}
            />
        );
    }

    private renderLine(node: Readonly<GNode & Hoverable & Selectable>, width: number, height: number, style: ShapeRenderStyle): VNode {
        const lineY = height / 2;
        const halfLength = getVisibleLineHalfLength(width, style.strokeWidth);
        const x1 = width / 2 - halfLength;
        const x2 = width / 2 + halfLength;
        const cssClasses = (node as any).cssClasses || [];
        const borderClass = cssClasses.find((cls: string) => cls.startsWith('border-'));
        const strokeDasharray = this.resolveDashArray(style.lineStyle, borderClass);
        return (
            <line
                class-sprotty-node={true}
                class-mouseover={node.hoverFeedback && !node.selected}
                x1={x1}
                y1={lineY}
                x2={x2}
                y2={lineY}
                stroke={style.stroke || 'black'}
                strokeWidth={style.strokeWidth || 2}
                stroke-dasharray={strokeDasharray}
            />
        );
    }

    private renderComposite(
        node: Readonly<GNode & Hoverable & Selectable>,
        width: number,
        height: number,
        shapeConfig?: NodeShapeConfig
    ): VNode {
        const components = shapeConfig?.components?.map(component => growComponent(component, shapeConfig, { width, height })) ?? [];
        const componentNode = { ...node, selected: false, hoverFeedback: false } as Readonly<GNode & Hoverable & Selectable>;
        const background = <rect x="0" y="0" width={width} height={height} fill="none" stroke="none" pointer-events="none" />;

        return (
            <g>
                {background}
                {components.map((component, componentIndex) => {
                    const rotation = component.rotation ?? 0;
                    const { width: visualWidth, height: visualHeight } = getVisualSize(component);
                    const centerX = component.x + component.width / 2;
                    const centerY = component.y + component.height / 2;
                    const child = this.renderComponent(componentNode, component, component.width, component.height);
                    const componentGroup = (
                        <g transform={`translate(${component.x} ${component.y}) rotate(${rotation} ${component.width / 2} ${component.height / 2})`}>
                            {child}
                        </g>
                    );
                    setAttr(componentGroup, 'data-composite-component-index', String(componentIndex));
                    on(componentGroup, 'mousedown', event => this.selectCompositeComponent(event, node, componentIndex));

                    const isComponentSelected = node.selected && (node as any).selectedComponentIndex === componentIndex;
                    const selectionLeft = centerX - visualWidth / 2;
                    const selectionTop = centerY - visualHeight / 2;
                    return (
                        <g>
                            {componentGroup}
                            {isComponentSelected ? (
                                <g>
                                    <rect
                                        class-composite-component-selection={true}
                                        x={selectionLeft - 2}
                                        y={selectionTop - 2}
                                        width={visualWidth + 4}
                                        height={visualHeight + 4}
                                        fill="none"
                                        pointer-events="none"
                                    />
                                    {component.resizeHorizontal !== false
                                        ? this.renderComponentResizeHandle(node, componentIndex, 'left', selectionLeft, centerY)
                                        : undefined}
                                    {component.resizeHorizontal !== false
                                        ? this.renderComponentResizeHandle(node, componentIndex, 'right', selectionLeft + visualWidth, centerY)
                                        : undefined}
                                    {component.resizeVertical !== false
                                        ? this.renderComponentResizeHandle(node, componentIndex, 'top', centerX, selectionTop)
                                        : undefined}
                                    {component.resizeVertical !== false
                                        ? this.renderComponentResizeHandle(node, componentIndex, 'bottom', centerX, selectionTop + visualHeight)
                                        : undefined}
                                </g>
                            ) : undefined}
                        </g>
                    );
                })}
            </g>
        );
    }

    private getCompositePreviewSize(node: EcoreInstanceNode, config: NodeShapeConfig, size: Dimension): Dimension {
        const growingLines = (config.components ?? []).map((component, index) => ({ component, index }))
            .filter(({ component }) => getLineGrowthAxis(component))
            .map(({ component, index }) => ({ component: growComponent(component, config, size), index }));
        if (!growingLines.length) return size;
        const previewSize = { ...size };
        for (const child of node.children) {
            if (child.type !== 'ecore:instance' || !(child instanceof GNode)) continue;
            const rule = config.childBindings?.find(binding => binding.childClass === (child as EcoreInstanceNode).eClassName);
            if (rule?.mode === 'none') continue;
            const center = {
                x: child.position.x + child.bounds.width / 2,
                y: child.position.y + child.bounds.height / 2
            };
            const extension = growingLines
                .filter(({ component, index }) => rule ? appliesToComponent(rule, component, index) : component.childBinding !== 'none')
                .map(({ component }) => getLineExtension(component, center))
                .find(candidate => candidate !== undefined);
            if (extension) previewSize[extension.axis] = Math.max(previewSize[extension.axis], size[extension.axis] + extension.amount);
        }
        return previewSize;
    }

    private selectCompositeComponent(event: Event, node: Readonly<GNode & Hoverable & Selectable>, componentIndex: number): void {
        if (!node.selected) return;
        event.preventDefault();
        event.stopPropagation();
        const selectedIndex = (node as any).selectedComponentIndex;
        this.actionDispatcher.dispatch(SetCompositeComponentAction.create(
            node.id,
            selectedIndex === componentIndex ? -1 : componentIndex
        ));
    }

    private renderComponentResizeHandle(
        node: Readonly<GNode & Hoverable & Selectable>,
        componentIndex: number,
        direction: 'left' | 'right' | 'top' | 'bottom',
        x: number,
        y: number
    ): VNode {
        const zoom = Math.max(0.01, Number((node.root as any).zoom) || 1);
        const handle = (
            <circle
                class-composite-component-resize-handle={true}
                cx={x}
                cy={y}
                r={6 / zoom}
            />
        );
        setAttr(handle, 'data-component-resize-handle', direction);
        on(handle, 'mousedown', event => this.startComponentResize(event as MouseEvent, node, componentIndex, direction));
        return handle;
    }

    private startComponentResize(
        event: MouseEvent,
        node: Readonly<GNode & Hoverable & Selectable>,
        componentIndex: number,
        direction: 'left' | 'right' | 'top' | 'bottom'
    ): void {
        event.preventDefault();
        event.stopPropagation();
        // The preview updates the live components, so keep the drag origin separate.
        const config = this.getShapeConfig(node);
        const components = config?.components?.map(component => ({ ...component }));
        const component = components?.[componentIndex];
        if (!config || !components || !component) return;
        const dimension = direction === 'left' || direction === 'right' ? 'width' : 'height';
        const fromStart = direction === 'left' || direction === 'top';
        const compositeSize = getCompositeSize(node, config);
        const initialSize = getVisualSize(growComponent(component, config, compositeSize))[dimension];
        const compositeSizeChange = compositeSize[dimension] - config[dimension];
        const coordinate = dimension === 'width' ? 'clientX' : 'clientY';
        const origin = event[coordinate];
        const rootZoom = Math.max(0.01, Number((node.root as any).zoom) || 1);
        let latest: Record<number, ComponentBounds> | undefined;

        const onMouseMove = (moveEvent: MouseEvent): void => {
            const delta = (moveEvent[coordinate] - origin) / rootZoom;
            const size = initialSize + (fromStart ? -delta : delta);
            latest = resizeLinkedComponents(components, componentIndex, dimension, size, fromStart, compositeSizeChange);
            this.actionDispatcher.dispatch(SetCompositeComponentAction.create(node.id, componentIndex, latest));
        };

        const onMouseUp = (): void => {
            document.removeEventListener('mousemove', onMouseMove);
            document.removeEventListener('mouseup', onMouseUp);
            if (!latest) return;
            this.actionDispatcher.dispatch(ChangeBoundsOperation.create(Object.entries(latest).map(([index, bounds]) => ({
                elementId: `${node.id}::component::${index}`,
                newPosition: { x: bounds.x, y: bounds.y },
                newSize: { width: bounds.width, height: bounds.height }
            }))));
        };

        document.addEventListener('mousemove', onMouseMove);
        document.addEventListener('mouseup', onMouseUp);
    }

    private renderComponent(
        node: Readonly<GNode & Hoverable & Selectable>,
        component: NodeShapeComponent,
        width: number,
        height: number
    ): VNode {
        const style = this.getShapeRenderStyle(component);
        switch (component.type) {
            case 'circle':
                return this.renderCircle(node, width, height, style);
            case 'arrow':
                return this.renderArrow(node, width, height, style);
            case 'line':
                return this.renderLine(node, width, height, style);
            case 'custom-svg':
                return this.renderCustomSvg(node, width, height, component);
            case 'composite':
                return this.renderComposite(node, width, height, component);
            default:
                return this.renderRectangle(node, width, height, style);
        }
    }

    private getShapeConfig(node: any): NodeShapeConfig | undefined {
        return node?.shapeConfig as NodeShapeConfig | undefined;
    }

    private getShapeRenderStyle(shapeConfig?: NodeShapeConfig): ShapeRenderStyle {
        if (!shapeConfig) {
            return {};
        }
        let fill: string;
        if (shapeConfig.filled === false) {
            fill = 'none';
        } else {
            fill = shapeConfig.fillColor || 'transparent';
        }
        return {
            fill: fill,
            stroke: shapeConfig.color,
            strokeWidth: shapeConfig.lineThickness,
            lineStyle: shapeConfig.lineStyle,
            cornerRadius: shapeConfig.cornerRadius,
            roundedCorners: shapeConfig.roundedCorners
        };
    }

    private resolveDashArray(lineStyle?: string, cssBorderClass?: string): string | undefined {
        if (lineStyle === 'dashed' || cssBorderClass === 'border-dashed') {
            return '5,5';
        }
        if (lineStyle === 'dotted' || cssBorderClass === 'border-dotted') {
            return '2,2';
        }
        return undefined;
    }

    private renderCustomSvg(node: Readonly<GNode & Hoverable & Selectable>, width: number, height: number, shapeConfig?: NodeShapeConfig): VNode {
        const content = shapeConfig?.svgContent;
        if (!content) {
            return this.renderRectangle(node, width, height, {});
        }

        const key = `${width}:${height}:${content}`;
        if (!this.svgImages.has(key)) {
            if (this.svgImages.size >= 256) this.svgImages.delete(this.svgImages.keys().next().value!);
            this.svgImages.set(key, this.createSvgImage(content, width, height));
        }
        const dataUri = this.svgImages.get(key);
        if (!dataUri) return this.renderRectangle(node, width, height, {});

        return (
            <image
                class-sprotty-node={true}
                class-mouseover={node.hoverFeedback && !node.selected}
                href={dataUri}
                x="0"
                y="0"
                width={width}
                height={height}
                preserveAspectRatio="xMidYMid meet"
            />
        );
    }

    private createSvgImage(content: string, width: number, height: number): string | undefined {
        const parser = new DOMParser();
        const svgDoc = parser.parseFromString(content, 'image/svg+xml');
        const parseError = svgDoc.querySelector('parsererror');
        if (parseError) return undefined;

        const sourceSvg = svgDoc.querySelector('svg');
        if (!sourceSvg) return undefined;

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

        sourceSvg.setAttribute('viewBox', viewBox);
        sourceSvg.setAttribute('width', width.toString());
        sourceSvg.setAttribute('height', height.toString());
        sourceSvg.setAttribute('preserveAspectRatio', 'xMidYMid meet');

        return `data:image/svg+xml,${encodeURIComponent(new XMLSerializer().serializeToString(sourceSvg))}`;
    }
}


@injectable()
export class EcoreCompartmentView extends ShapeView {
    override render(model: Readonly<GCompartment>, context: RenderingContext): VNode | undefined {
        if (!this.isVisible(model, context)) {
            return undefined;
        }

        const rectSize = Dimension.isValid(model.size) ? model.size : Dimension.ZERO;
        const rect = (
            <rect
                class-sprotty-comp={true}
                x='0'
                y='0'
                width={rectSize.width}
                height={rectSize.height}
            />
        );

        setAttr(rect, 'data-type', model.type);

        const vnode = (
            <g>
                {rect}
                {context.renderChildren(model)}
            </g>
        );

        return vnode;
    }
}
