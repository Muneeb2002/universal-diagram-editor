export type ResizeDimension = 'width' | 'height';
export type ComponentBounds = { x: number; y: number; width: number; height: number };
type Size = Pick<ComponentBounds, ResizeDimension>;

export interface ResizeLinks {
    widthResizeGroup?: string;
    heightResizeGroup?: string;
}

export interface CompositeGrowth {
    growWidthWithComposite?: boolean;
    growHeightWithComposite?: boolean;
}

export interface ResizableComponent extends ComponentBounds, ResizeLinks, CompositeGrowth {
    rotation?: number;
}

export const resizeGroupProperty = {
    width: 'widthResizeGroup',
    height: 'heightResizeGroup'
} as const;

export function isQuarterTurn(rotation = 0): boolean {
    return Math.abs(Math.round(rotation / 90)) % 2 === 1;
}

export function getVisualSize(component: ResizableComponent): { width: number; height: number } {
    return isQuarterTurn(component.rotation)
        ? { width: component.height, height: component.width }
        : { width: component.width, height: component.height };
}

export function getCompositeSize(
    node: { size: Size; layoutOptions?: { prefWidth?: unknown; prefHeight?: unknown } },
    fallback: Size
): Size {
    // The label layouter can temporarily replace a node's size. Resize feedback updates the preferred size.
    const preferredWidth = Number(node.layoutOptions?.prefWidth);
    const preferredHeight = Number(node.layoutOptions?.prefHeight);
    return {
        width: preferredWidth > 0 ? preferredWidth : Math.max(0, node.size.width) || fallback.width,
        height: preferredHeight > 0 ? preferredHeight : Math.max(0, node.size.height) || fallback.height
    };
}

export function growComponent<T extends ResizableComponent>(component: T, defaultSize: Size, size: Size): T {
    if (!component.growWidthWithComposite && !component.growHeightWithComposite) return component;

    const visual = getVisualSize(component);
    const widthDelta = component.growWidthWithComposite ? Math.max(1 - visual.width, size.width - defaultSize.width) : 0;
    const heightDelta = component.growHeightWithComposite ? Math.max(1 - visual.height, size.height - defaultSize.height) : 0;
    const rotated = isQuarterTurn(component.rotation);
    const localWidthDelta = rotated ? heightDelta : widthDelta;
    const localHeightDelta = rotated ? widthDelta : heightDelta;
    return {
        ...component,
        x: component.x + (widthDelta - localWidthDelta) / 2,
        y: component.y + (heightDelta - localHeightDelta) / 2,
        width: component.width + localWidthDelta,
        height: component.height + localHeightDelta
    };
}

export function resizeLinkedComponents(
    components: readonly ResizableComponent[],
    sourceIndex: number,
    dimension: ResizeDimension,
    size: number,
    fromStart = false,
    compositeSizeChange = 0
): Record<number, ComponentBounds> {
    const property = resizeGroupProperty[dimension];
    const group = components[sourceIndex][property];
    const growthProperty = dimension === 'width' ? 'growWidthWithComposite' : 'growHeightWithComposite';
    const linked = components.map((component, index) => ({ component, index }))
        .filter(({ component, index }) => index === sourceIndex || (!!group && component[property] === group));
    const minimumSize = compositeSizeChange > 0 && linked.some(({ component }) => component[growthProperty])
        ? 1 + compositeSizeChange
        : 1;
    const displaySize = Math.max(minimumSize, size);
    const updates: Record<number, ComponentBounds> = {};
    linked.forEach(({ component, index }) => {
        const visual = getVisualSize(component);
        const growth = component[growthProperty] ? compositeSizeChange : 0;
        const baseSize = displaySize - growth;
        const delta = baseSize - visual[dimension];
        const centerShift = (fromStart ? -delta : delta) / 2;
        visual[dimension] = baseSize;
        const rotated = isQuarterTurn(component.rotation);
        const width = rotated ? visual.height : visual.width;
        const height = rotated ? visual.width : visual.height;
        updates[index] = {
            x: component.x + (component.width - width) / 2 + (dimension === 'width' ? centerShift : 0),
            y: component.y + (component.height - height) / 2 + (dimension === 'height' ? centerShift : 0),
            width,
            height
        };
    });
    return updates;
}
