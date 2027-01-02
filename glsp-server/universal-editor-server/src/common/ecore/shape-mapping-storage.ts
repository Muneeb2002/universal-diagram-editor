/**
 * @author Abigail Sotomayor <s205720@dtu.dk>
 */
import { injectable } from 'inversify';
import type { Point } from '@eclipse-glsp/protocol';
import type { EcoreInstance } from './instance-model-types';

export type ChildBindingMode = 'none' | 'inside' | 'on' | 'both';

export interface ChildBindingRule {
    childClass: string;
    mode: ChildBindingMode;
    componentId?: string;
    componentIndex?: number;
}

export function appliesToComponent(rule: ChildBindingRule, component: ShapeComponent, index: number): boolean {
    return rule.componentId !== undefined ? rule.componentId === component.id : rule.componentIndex === index;
}

export interface ShapeConfig {
    type: string;
    width: number;
    height: number;
    cornerRadius?: number;
    roundedCorners?: Array<'top-left' | 'top-right' | 'bottom-left' | 'bottom-right'>;
    resizeHorizontal?: boolean;
    resizeVertical?: boolean;
    childBinding?: ChildBindingMode;
    laneLayout?: 'stack';
    laneLayoutBand?: string;
    connectionPoints?: Point[];
    color: string;
    fillColor: string;
    filled?: boolean;
    lineThickness: number;
    lineStyle: 'solid' | 'dashed' | 'dotted';
    arrowType?: 'filled-triangle' | 'open-triangle' | 'open-arrow' | 'diamond' | 'none';
    startMarker?: 'circle';
    svgContent?: string;
    components?: ShapeComponent[];
}

export interface ShapeComponent extends ShapeConfig {
    id?: string;
    name?: string;
    x: number;
    y: number;
    rotation?: number;
    widthResizeGroup?: string;
    heightResizeGroup?: string;
    growWidthWithComposite?: boolean;
    growHeightWithComposite?: boolean;
}

export function resolveShapeComponents(
    config: ShapeConfig,
    componentBounds: EcoreInstance['componentBounds'],
    stackedSize?: { width: number; height: number }
): ShapeComponent[] | undefined {
    return config.components?.map((original, index) => {
        const component = { ...original, ...componentBounds?.[String(index)] };
        if (!stackedSize || (original.rotation ?? 0) % 360 !== 0) return component;

        const isBand = !!config.laneLayoutBand && original.id === config.laneLayoutBand;
        // Fit full-span frames and name bands to the stacked instance for rendering and child binding.
        if (isBand) component.growWidthWithComposite = undefined;
        if (!isBand && original.x === 0 && original.width === config.width) {
            component.x = 0;
            component.width = stackedSize.width;
            component.resizeHorizontal = false;
            component.growWidthWithComposite = undefined;
        }
        if (isBand || (original.y === 0 && original.height === config.height)) {
            component.y = 0;
            component.height = stackedSize.height;
            component.resizeVertical = false;
            component.growHeightWithComposite = undefined;
        }
        return component;
    });
}

export function growShapeComponent(
    component: ShapeComponent,
    defaultSize: Pick<ShapeConfig, 'width' | 'height'>,
    size: Pick<ShapeConfig, 'width' | 'height'>
): ShapeComponent {
    if (!component.growWidthWithComposite && !component.growHeightWithComposite) return component;

    // Growth is along the displayed axes, including for a vertical line stored as a rotated horizontal segment.
    const rotated = Math.abs(Math.round((component.rotation ?? 0) / 90)) % 2 === 1;
    const visualWidth = rotated ? component.height : component.width;
    const visualHeight = rotated ? component.width : component.height;
    const widthDelta = component.growWidthWithComposite ? Math.max(1 - visualWidth, size.width - defaultSize.width) : 0;
    const heightDelta = component.growHeightWithComposite ? Math.max(1 - visualHeight, size.height - defaultSize.height) : 0;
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

export interface ShapeMapping {
    className: string;
    shapeId: string;
    shapeName: string;
    shapeConfig: ShapeConfig;
    childBindings?: ChildBindingRule[];
    enumAttribute?: string;
    enumValue?: string;
    sourceReferenceName?: string;
    targetReferenceName?: string;
    sourceClass?: string;
    targetClass?: string;
    sourceTargetPairs?: Array<{
        sourceClass: string;
        targetClass: string;
    }>;
}

@injectable()
export class ShapeMappingStorage {
    protected mappings: Map<string, ShapeMapping> = new Map();

    public updateMappings(mappings: ShapeMapping[]): void {
        this.mappings.clear();
        for (const mapping of mappings) {
            if (mapping?.className && mapping?.shapeConfig) {
                const mappingKey = mapping.enumAttribute && mapping.enumValue
                    ? this.getMappingKey(mapping.className, mapping.enumAttribute, mapping.enumValue)
                    : this.getMappingKey(mapping.className);
                this.mappings.set(mappingKey, mapping);
            }
        }
        console.log('[ShapeMappingStorage] Updated mappings for', this.mappings.size, 'classes/submappings');
    }

    
    private getMappingKey(className: string, enumAttribute?: string, enumValue?: string): string {
        if (enumAttribute && enumValue) {
            return `${className}:${enumAttribute}:${enumValue}`;
        }
        return className;
    }

    public getMapping(className: string, enumAttribute?: string, enumValue?: string): ShapeMapping | undefined {
        if (enumAttribute && enumValue) {
            const subMappingKey = this.getMappingKey(className, enumAttribute, enumValue);
            const subMapping = this.mappings.get(subMappingKey);
            if (subMapping) {
                return subMapping;
            }
        }
        const baseMappingKey = this.getMappingKey(className);
        return this.mappings.get(baseMappingKey);
    }

    public getChildBindings(mapping: ShapeMapping): ChildBindingRule[] | undefined {
        if (!mapping.enumAttribute) return mapping.childBindings;

        const defaults = this.getMapping(mapping.className)?.childBindings;
        if (!defaults?.length) return mapping.childBindings;
        const rules = new Map((mapping.childBindings ?? []).map(rule => [rule.childClass, rule]));
        for (const rule of defaults) {
            if (rules.has(rule.childClass)) continue;
            const config = mapping.shapeConfig;
            const hasMatchingPart = config.type === 'composite'
                ? config.components?.some((part, index) => appliesToComponent(rule, part, index))
                : rule.componentId === undefined && rule.componentIndex === undefined;
            if (rule.mode === 'none' || hasMatchingPart) rules.set(rule.childClass, rule);
        }
        return [...rules.values()];
    }

    public clear(): void {
        this.mappings.clear();
    }

    public getMappings(): ShapeMapping[] {
        return [...this.mappings.values()];
    }
}

