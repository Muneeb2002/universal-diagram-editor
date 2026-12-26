export type ChildBindingMode = 'none' | 'inside' | 'on' | 'both';

export interface ChildBindingRule {
    childClass: string;
    mode: ChildBindingMode;
    componentId?: string;
    componentIndex?: number;
}

export function appliesToComponent(
    rule: ChildBindingRule, component: { id?: string }, index: number
): boolean {
    return rule.componentId !== undefined ? rule.componentId === component.id : rule.componentIndex === index;
}
