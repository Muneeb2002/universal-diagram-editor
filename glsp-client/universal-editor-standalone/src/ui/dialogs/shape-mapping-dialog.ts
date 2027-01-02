/**
 * @author Abigail Sotomayor <s205720@dtu.dk>
 */
import { GLSPActionDispatcher } from '@eclipse-glsp/client';
import { GraphicalElement } from '../../graphical-model-editor';
import { createSaveShapeMappingsAction, createApplyShapeMappingsAction, createOpenClassPropertiesAction } from '../../ecore-client-actions';
import { getContainmentRequirements } from '../../containment-utils';
import { appliesToComponent, ChildBindingMode, ChildBindingRule } from '../../child-binding';

export interface ShapeMapping {
    className: string;
    shapeId: string;
    shapeName: string;
    shapeConfig: Omit<GraphicalElement, 'id' | 'x' | 'y' | 'selected'>;
    childBindings?: ChildBindingRule[];
    // Optional enum conditions for submappings
    enumAttribute?: string; // Name of the enum attribute (e.g., "Status")
    enumValue?: string; // Value of the enum literal (e.g., "Active", "Pending")
    // Optional: for arc/edge classes, which reference is diagram source/target (e.g. x → source, y → target)
    sourceReferenceName?: string;
    targetReferenceName?: string;
    // Optional: type of source/target end (e.g. Node); subclasses (Place, Transition) are valid
    sourceClass?: string;
    targetClass?: string;
    // Optional: allowed concrete (sourceClass, targetClass) pairs to restrict valid connections
    sourceTargetPairs?: Array<{
        sourceClass: string;
        targetClass: string;
    }>;
}

export interface ShapeMappingScope {
    storageKey: string;
    classNames: ReadonlySet<string>;
    shapes: Map<string, GraphicalElement>;
}

export class ShapeMappingDialog {
    private dialog: HTMLElement | null = null;
    private backdrop: HTMLElement | null = null;
    private actionDispatcher: GLSPActionDispatcher | null = null;
    private mappings: Map<string, ShapeMapping> = new Map();
    private savedShapes: Map<string, GraphicalElement> = new Map();
    private classNames: string[] = [];
    private mappingsJustLoaded: boolean = false;
    private scope?: ShapeMappingScope;

    constructor(actionDispatcher: GLSPActionDispatcher) {
        this.actionDispatcher = actionDispatcher;
    }

    /**
     * Get the action dispatcher (for future use with server actions)
     */
    public getActionDispatcher(): GLSPActionDispatcher | null {
        return this.actionDispatcher;
    }

    public setGraphicalModelScope(scope?: ShapeMappingScope): void {
        const changed = this.scope?.storageKey !== scope?.storageKey;
        this.scope = scope;
        if (scope) {
            this.savedShapes = scope.shapes;
            this.classNames = [...scope.classNames];
        }
        if (changed) {
            this.mappings.clear();
            this.mappingsJustLoaded = false;
            this.loadMappings(false);
        } else if (scope) {
            for (const [key, mapping] of this.mappings) {
                if (!this.isMappingInScope(mapping)) {
                    this.mappings.delete(key);
                }
            }
        }
    }

    private isMappingInScope(mapping: ShapeMapping): boolean {
        return !this.scope || (this.scope.classNames.has(mapping.className) && this.scope.shapes.has(mapping.shapeId));
    }

    private addMappingEntries(mappings: ShapeMapping[]): void {
        mappings.forEach((mapping, index) => {
            if (mapping?.className && this.isMappingInScope(mapping)) {
                const normalized = this.normalizeMapping(mapping, index);
                this.mappings.set(this.getMappingKey(normalized.className, normalized.enumAttribute, normalized.enumValue), normalized);
            }
        });
    }

    private get mappingStorageKey(): string {
        return this.scope?.storageKey ?? 'shapeMappings';
    }

    public show(classNames: string[], savedShapes: Map<string, GraphicalElement>, mode: 'create' | 'edit' = 'create'): void {
        this.classNames = classNames;
        this.savedShapes = new Map(
            Array.from(savedShapes.entries()).map(([id, shape]) => {
                const normalized: GraphicalElement = {
                    ...shape,
                    arrowType: shape.type === 'arrow'
                        ? (shape.arrowType ?? 'filled-triangle')
                        : undefined
                };
                return [id, normalized];
            })
        );

        if (this.actionDispatcher) {
            this.actionDispatcher.dispatch(createOpenClassPropertiesAction()).catch(() => {
            });
        }

        if (mode === 'create') {
            this.mappings.clear();
            this.mappingsJustLoaded = false;
        } else if (!this.mappingsJustLoaded) {
            this.loadMappings();
            this.mappingsJustLoaded = false;
        } else {
            this.mappingsJustLoaded = false;
        }

        this.createDialog();
        document.body.appendChild(this.backdrop!);
        document.body.appendChild(this.dialog!);
    }

    private createDialog(): void {
        this.backdrop = document.createElement('div');
        this.backdrop.style.cssText = `
            position: fixed;
            top: 0;
            left: 0;
            width: 100%;
            height: 100%;
            background: rgba(0, 0, 0, 0.5);
            z-index: 1000;
        `;
        this.backdrop.addEventListener('click', () => this.hide());

        this.dialog = document.createElement('div');
        this.dialog.style.cssText = `
            position: fixed;
            top: 50%;
            left: 50%;
            transform: translate(-50%, -50%);
            background: white;
            border-radius: 8px;
            box-shadow: 0 4px 20px rgba(0, 0, 0, 0.3);
            z-index: 1001;
            width: 90%;
            max-width: 1000px;
            max-height: 80vh;
            display: flex;
            flex-direction: column;
            font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
        `;

        this.dialog.innerHTML = `
            <div style="padding: 20px; border-bottom: 1px solid #eee; display: flex; justify-content: space-between; align-items: center;">
                <h2 style="margin: 0; color: #333; font-size: 24px;">Map Metamodel Classes to Graphical Shapes</h2>
                <button id="closeMappingDialog" style="background: none; border: none; font-size: 24px; cursor: pointer; color: #666;">&times;</button>
            </div>
            <div style="flex: 1; overflow-y: auto; padding: 20px;">
                <div id="mappingsContainer" style="display: flex; flex-direction: column; gap: 15px;">
                    ${this.createMappingRows()}
                </div>
            </div>
            <div style="padding: 15px; border-top: 1px solid #eee; display: flex; justify-content: flex-end; gap: 10px;">
                <button id="loadMappings" style="
                    background: #007acc;
                    color: white;
                    border: none;
                    padding: 10px 20px;
                    border-radius: 4px;
                    cursor: pointer;
                    font-size: 14px;
                ">Load Mappings</button>
                <button id="applyMappings" style="
                    background: #007acc;
                    color: white;
                    border: none;
                    padding: 10px 20px;
                    border-radius: 4px;
                    cursor: pointer;
                    font-size: 14px;
                ">Apply Mappings</button>
                <button id="saveMappings" style="
                    background: #007acc;
                    color: white;
                    border: none;
                    padding: 10px 20px;
                    border-radius: 4px;
                    cursor: pointer;
                    font-size: 14px;
                    font-weight: 500;
                ">Save Mappings</button>
            </div>
        `;

        this.setupEventListeners();

        // Attach arc mapping and pair event listeners for all classes after initial render
        this.classNames.forEach(className => {
            this.attachArcMappingEventListeners(className);
            this.attachPairEventListeners(className);
        });
    }

    private createMappingRows(): string {
        if (this.classNames.length === 0) {
            return '<div style="text-align: center; color: #666; padding: 40px;">No metamodel classes available. Please load a metamodel first.</div>';
        }

        if (this.savedShapes.size === 0) {
            return '<div style="text-align: center; color: #666; padding: 40px;">No graphical shapes available. Please create and save shapes in the Graphical Model Editor first.</div>';
        }

        const shapesArray = Array.from(this.savedShapes.values());
        const toolbar = (window as any).globalToolbar;
        const classInfoList = toolbar && toolbar.allClasses ? toolbar.allClasses : [];
        const enumNames = toolbar && toolbar.getEnumNames ? toolbar.getEnumNames() : [];

        const rootClassNames = this.getRootClassNames();
        const mappableClassNames = this.classNames.filter(className => {
            if (this.scope || this.canHaveSourceTargetMapping(className, classInfoList)) {
                return true;
            }
            return !rootClassNames.has(className);
        });

        return mappableClassNames.map(className => {
            const classInfo = classInfoList.find((c: any) => c.className === className);
            const enumAttributes = classInfo?.attributes?.filter((attr: any) =>
                enumNames.includes(attr.type)
            ) || [];

            const baseMappingKey = this.getMappingKey(className);
            const baseMapping = this.mappings.get(baseMappingKey);
            const baseSelectedShapeId = baseMapping ? baseMapping.shapeId : '';

            const enumSubmappings: Array<{ attrName: string; enumType: string; literals: string[] }> = [];
            for (const enumAttr of enumAttributes) {
                const enumType = enumAttr.type;
                const literals = this.getEnumLiterals(enumType);
                if (literals.length > 0) {
                    enumSubmappings.push({ attrName: enumAttr.name, enumType, literals });
                }
            }

            let html = `
                <div class="mapping-row" data-class-name="${className}" style="
                    border: 1px solid #ddd;
                    border-radius: 6px;
                    padding: 15px;
                    background: white;
                    margin-bottom: 10px;
                ">
                    <div style="display: flex; align-items: center; gap: 15px;">
                        <div style="flex: 1;">
                            <label style="display: block; margin-bottom: 5px; font-weight: 500; color: #555;">Class:</label>
                            <div style="font-size: 16px; color: #333; font-weight: 600;">${className}</div>
                        </div>
                        <div style="flex: 2;">
                            <label style="display: block; margin-bottom: 5px; font-weight: 500; color: #555;">Base Mapping (Default):</label>
                            <select class="shape-select" data-class="${className}" data-mapping-type="base" style="
                                width: 100%;
                                padding: 8px;
                                border: 1px solid #ddd;
                                border-radius: 4px;
                                font-size: 14px;
                            ">
                                <option value="">-- Select a shape --</option>
                                ${shapesArray.map(shape => `
                                    <option value="${shape.id}" ${shape.id === baseSelectedShapeId ? 'selected' : ''}>
                                        ${shape.name} (${shape.type})
                                    </option>
                                `).join('')}
                            </select>
                        </div>
                        <div style="flex: 1; text-align: center;">
                            ${baseMapping ? `
                                <div style="padding: 8px; background: #d4edda; border-radius: 4px; color: #155724; font-size: 12px;">
                                    ✓ Mapped
                                </div>
                            ` : `
                                <div style="padding: 8px; background: #f8d7da; border-radius: 4px; color: #721c24; font-size: 12px;">
                                    Not mapped
                                </div>
                            `}
                        </div>
                    </div>
                    <div data-child-bindings></div>
                    <div class="arc-reference-mapping-container" data-class="${className}">${this.renderArcReferenceMapping(className, baseMapping, classInfoList)}</div>
                    <div class="source-target-pairs-wrapper" data-class="${className}">${this.renderSourceTargetPairsBlock(className, baseMapping, rootClassNames, classInfoList)}</div>
            `;
                    
            for (const { attrName, enumType, literals } of enumSubmappings) {
                html += `
                    <div style="margin-top: 15px; padding-top: 15px; border-top: 1px solid #eee;">
                        <div style="margin-bottom: 10px; font-weight: 500; color: #555; font-size: 14px;">
                            Submappings for ${attrName} (${enumType}):
                        </div>
                        <div style="display: flex; flex-direction: column; gap: 10px;">
                `;

                for (const literal of literals) {
                    const subMappingKey = this.getMappingKey(className, attrName, literal);
                    const subMapping = this.mappings.get(subMappingKey);
                    const subSelectedShapeId = subMapping ? subMapping.shapeId : '';

                    html += `
                        <div data-conditional-mapping>
                        <div style="display: flex; align-items: center; gap: 15px; padding: 10px; background: #f8f9fa; border-radius: 4px;">
                            <div style="flex: 1;">
                                <label style="display: block; margin-bottom: 5px; font-weight: 500; color: #555; font-size: 12px;">When ${attrName} = ${literal}:</label>
                            </div>
                            <div style="flex: 2;">
                                <select class="shape-select" data-class="${className}" data-enum-attr="${attrName}" data-enum-value="${literal}" data-mapping-type="sub" style="
                                    width: 100%;
                                    padding: 6px;
                                    border: 1px solid #ddd;
                                    border-radius: 4px;
                                    font-size: 13px;
                                ">
                                    <option value="">-- Use base mapping --</option>
                                    ${shapesArray.map(shape => `
                                        <option value="${shape.id}" ${shape.id === subSelectedShapeId ? 'selected' : ''}>
                                            ${shape.name} (${shape.type})
                                        </option>
                                    `).join('')}
                                </select>
                            </div>
                            <div style="flex: 1; text-align: center;">
                                ${subMapping ? `
                                    <div style="padding: 6px; background: #d4edda; border-radius: 4px; color: #155724; font-size: 11px;">
                                        ✓ Mapped
                                    </div>
                                ` : `
                                    <div style="padding: 6px; background: #fff3cd; border-radius: 4px; color: #856404; font-size: 11px;">
                                        Uses base
                                    </div>
                                `}
                            </div>
                        </div>
                        <div data-child-bindings></div>
                        </div>
                    `;
                }

                html += `
                        </div>
                    </div>
                `;
            }

            html += `</div>`;
            return html;
        }).join('');
    }

    /**
     * Get mapping key for a class, optionally with enum conditions
     */
    private getMappingKey(className: string, enumAttribute?: string, enumValue?: string): string {
        if (enumAttribute && enumValue) {
            return `${className}:${enumAttribute}:${enumValue}`;
        }
        return className;
    }

    /**
     * Get enum literal values for a given enum type name
     */
    private getEnumLiterals(enumTypeName: string): string[] {
        const toolbar = (window as any).globalToolbar;
        if (toolbar && typeof toolbar.getEnumLiterals === 'function') {
            return toolbar.getEnumLiterals(enumTypeName);
        }
        return [];
    }

    /**
     * Gets the set of root class names (classes with no containment requirements).
     */
    private getRootClassNames(): Set<string> {
        const toolbar = (window as any).globalToolbar;
        const classInfoList = toolbar && toolbar.allClasses ? toolbar.allClasses : [];
        const rootClassNames = new Set<string>();

        if (classInfoList.length > 0) {
            classInfoList.forEach((cls: any) => {
                const requirements = getContainmentRequirements(cls.className, classInfoList);
                if (requirements.length === 0) {
                    rootClassNames.add(cls.className);
                }
            });
        }

        return rootClassNames;
    }

    /**
     * Returns true when the class has at least two non-containment references,
     * so it can be mapped as a link/edge with a source and target reference.
     */
    private canHaveSourceTargetMapping(className: string, classInfoList: any[]): boolean {
        const classInfo = classInfoList.find((c: any) => c.className === className);
        const refs = classInfo?.references?.filter((r: any) => !r.containment) ?? [];
        return refs.length >= 2;
    }

    /**
     * Renders the reference mapping section: which reference is source/target and source/target types.
     * Shown when the class has at least two non-containment references and a shape is selected.
     */
    private renderArcReferenceMapping(
        className: string,
        baseMapping: ShapeMapping | undefined,
        classInfoList: any[]
    ): string {
        if (!baseMapping || !this.canHaveSourceTargetMapping(className, classInfoList)) {
            return '';
        }
        const classInfo = classInfoList.find((c: any) => c.className === className);
        const refs = classInfo?.references?.filter((r: any) => !r.containment) ?? [];
        const refNames = refs.map((r: any) => r.name).filter(Boolean);
        if (refNames.length < 2) {
            return '';
        }
        const mappingKey = this.getMappingKey(className);
        const mapping = this.mappings.get(mappingKey);
        // All classes (including abstract) for source/target type — only exclude the current arc class
        const availableTypeNames = classInfoList
            .map((c: any) => c.className)
            .filter((cn: string) => Boolean(cn) && cn !== className);

        return `
            <div class="arc-reference-mapping" data-class="${className}" style="margin-top: 15px; padding-top: 15px; border-top: 1px solid #eee;">
                <div style="margin-bottom: 10px; font-weight: 500; color: #555; font-size: 13px;">Reference mapping (source and target):</div>
                <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 12px 20px; align-items: center;">
                    <div>
                        <label style="display: block; margin-bottom: 4px; font-size: 12px; color: #666;">Reference as source</label>
                        <select class="arc-source-ref-select" data-class="${className}" style="width: 100%; padding: 6px; border: 1px solid #ddd; border-radius: 4px; font-size: 13px;">
                            <option value="">-- Select --</option>
                            ${refNames.map((name: string) => `
                                <option value="${name}" ${mapping?.sourceReferenceName === name ? 'selected' : ''}>${name}</option>
                            `).join('')}
                        </select>
                    </div>
                    <div>
                        <label style="display: block; margin-bottom: 4px; font-size: 12px; color: #666;">Reference as target</label>
                        <select class="arc-target-ref-select" data-class="${className}" style="width: 100%; padding: 6px; border: 1px solid #ddd; border-radius: 4px; font-size: 13px;">
                            <option value="">-- Select --</option>
                            ${refNames.map((name: string) => `
                                <option value="${name}" ${mapping?.targetReferenceName === name ? 'selected' : ''}>${name}</option>
                            `).join('')}
                        </select>
                    </div>
                    <div>
                        <label style="display: block; margin-bottom: 4px; font-size: 12px; color: #666;">Source type (e.g. Node)</label>
                        <select class="arc-source-type-select" data-class="${className}" style="width: 100%; padding: 6px; border: 1px solid #ddd; border-radius: 4px; font-size: 13px;">
                            <option value="">-- Select --</option>
                            ${availableTypeNames.map((cn: string) => `
                                <option value="${cn}" ${mapping?.sourceClass === cn ? 'selected' : ''}>${cn}</option>
                            `).join('')}
                        </select>
                    </div>
                    <div>
                        <label style="display: block; margin-bottom: 4px; font-size: 12px; color: #666;">Target type (e.g. Node)</label>
                        <select class="arc-target-type-select" data-class="${className}" style="width: 100%; padding: 6px; border: 1px solid #ddd; border-radius: 4px; font-size: 13px;">
                            <option value="">-- Select --</option>
                            ${availableTypeNames.map((cn: string) => `
                                <option value="${cn}" ${mapping?.targetClass === cn ? 'selected' : ''}>${cn}</option>
                            `).join('')}
                        </select>
                    </div>
                </div>
                <div style="font-size: 11px; color: #999; margin-top: 6px;">Map references to diagram source/target and set allowed end types. Use Source/Target Pairs below to restrict allowed (source, target) class pairs.</div>
            </div>
        `;
    }

    /**
     * Renders the Source/Target Pairs block when the class has source/target mapping (at least two references, shape selected).
     */
    private renderSourceTargetPairsBlock(
        className: string,
        baseMapping: ShapeMapping | undefined,
        rootClassNames: Set<string>,
        classInfoList: any[]
    ): string {
        if (!this.canHaveSourceTargetMapping(className, classInfoList) || !baseMapping) {
            return '';
        }
        return `
            <div class="source-target-pairs-block" data-class="${className}" style="margin-top: 15px; padding-top: 15px; border-top: 1px solid #eee;">
                <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 10px;">
                    <label style="font-weight: 500; color: #555; font-size: 13px;">Source/Target Pairs (optional — restrict allowed pairs):</label>
                    <button type="button" class="add-source-target-pair-btn" data-class="${className}" style="
                        padding: 4px 12px;
                        background: #007acc;
                        color: white;
                        border: none;
                        border-radius: 4px;
                        cursor: pointer;
                        font-size: 12px;
                    ">+ Add Pair</button>
                </div>
                <div class="source-target-pairs-container" data-class="${className}" style="display: flex; flex-direction: column; gap: 10px;">
                    ${this.renderSourceTargetPairs(className, baseMapping, rootClassNames)}
                </div>
            </div>
        `;
    }

    private renderSourceTargetPairs(className: string, mapping: ShapeMapping | undefined, rootClassNames: Set<string>): string {
        const pairs = mapping?.sourceTargetPairs || [];
        if (pairs.length === 0) {
            return '<div style="color: #999; font-size: 12px; font-style: italic;">No source/target pairs configured</div>';
        }

        // Filter out root classes and the current class from options
        const availableClassNames = this.classNames.filter(cn => cn !== className && !rootClassNames.has(cn));

        return pairs.map((pair, index) => `
            <div class="source-target-pair-row" data-class="${className}" data-pair-index="${index}" style="
                display: flex;
                gap: 10px;
                align-items: center;
                padding: 8px;
                background: #f8f9fa;
                border-radius: 4px;
                border: 1px solid #e0e0e0;
            ">
                <div style="flex: 1;">
                    <select class="pair-source-select" data-class="${className}" data-pair-index="${index}" style="
                        width: 100%;
                        padding: 6px;
                        border: 1px solid #ddd;
                        border-radius: 4px;
                        font-size: 13px;
                    ">
                        <option value="">-- Select Source --</option>
                        ${availableClassNames.map(cn => `
                            <option value="${cn}" ${pair.sourceClass === cn ? 'selected' : ''}>${cn}</option>
                        `).join('')}
                    </select>
                </div>
                <div style="flex: 0 0 auto; color: #666; font-size: 14px;">→</div>
                <div style="flex: 1;">
                    <select class="pair-target-select" data-class="${className}" data-pair-index="${index}" style="
                        width: 100%;
                        padding: 6px;
                        border: 1px solid #ddd;
                        border-radius: 4px;
                        font-size: 13px;
                    ">
                        <option value="">-- Select Target --</option>
                        ${availableClassNames.map(cn => `
                            <option value="${cn}" ${pair.targetClass === cn ? 'selected' : ''}>${cn}</option>
                        `).join('')}
                    </select>
                </div>
                <button type="button" class="remove-pair-btn" data-class="${className}" data-pair-index="${index}" style="
                    padding: 4px 8px;
                    background: #dc3545;
                    color: white;
                    border: none;
                    border-radius: 4px;
                    cursor: pointer;
                    font-size: 12px;
                ">×</button>
            </div>
        `).join('');
    }

    private setupEventListeners(): void {
        const closeBtn = this.dialog!.querySelector('#closeMappingDialog');
        const saveBtn = this.dialog!.querySelector('#saveMappings');
        const loadBtn = this.dialog!.querySelector('#loadMappings');
        const applyBtn = this.dialog!.querySelector('#applyMappings');

        closeBtn?.addEventListener('click', () => this.hide());

        saveBtn?.addEventListener('click', () => this.saveMappings());
        loadBtn?.addEventListener('click', () => this.loadMappingsFromFile());
        applyBtn?.addEventListener('click', () => this.applyMappings());

        // Handle shape selection changes
        const shapeSelects = this.dialog!.querySelectorAll<HTMLSelectElement>('.shape-select');
        shapeSelects.forEach(select => {
            const target = select;
            const className = target.getAttribute('data-class')!;
            const mappingType = target.getAttribute('data-mapping-type'); // 'base' or 'sub'
            const enumAttr = target.getAttribute('data-enum-attr');
            const enumValue = target.getAttribute('data-enum-value');
            const mappingKey = mappingType === 'sub' && enumAttr && enumValue
                ? this.getMappingKey(className, enumAttr, enumValue)
                : this.getMappingKey(className);
            const bindingEditor = target.closest(mappingType === 'sub' ? '[data-conditional-mapping]' : '.mapping-row')
                ?.querySelector('[data-child-bindings]');
            this.renderChildBindingEditor(bindingEditor, this.mappings.get(mappingKey));

            select.addEventListener('change', () => {
                const shapeId = target.value;

                if (shapeId) {
                    const shape = this.savedShapes.get(shapeId);
                    if (shape) {
                        const existingMapping = this.mappings.get(mappingKey);
                        const mapping: ShapeMapping = {
                            className,
                            shapeId: shape.id,
                            shapeName: shape.name,
                            shapeConfig: this.createShapeConfig(shape),
                            childBindings: existingMapping?.childBindings,
                            enumAttribute: enumAttr || undefined,
                            enumValue: enumValue || undefined,
                            sourceReferenceName: existingMapping?.sourceReferenceName,
                            targetReferenceName: existingMapping?.targetReferenceName,
                            sourceClass: existingMapping?.sourceClass,
                            targetClass: existingMapping?.targetClass,
                            sourceTargetPairs: existingMapping?.sourceTargetPairs || []
                        };
                        this.mappings.set(mappingKey, mapping);
                        // Refresh the pairs UI if this is a base mapping
                        if (mappingType === 'base') {
                            this.refreshSourceTargetPairs(className);
                        }
                    }
                } else {
                    this.mappings.delete(mappingKey);
                    if (mappingType === 'base') {
                        this.refreshSourceTargetPairs(className);
                    }
                }
                this.renderChildBindingEditor(bindingEditor, this.mappings.get(mappingKey));
                this.updateMappingStatus(className, enumAttr, enumValue);
            });
        });

        // Handle remove pair button
        const removePairBtns = this.dialog!.querySelectorAll('.remove-pair-btn');
        removePairBtns.forEach(btn => {
            btn.addEventListener('click', (e) => {
                const target = e.target as HTMLButtonElement;
                const className = target.getAttribute('data-class')!;
                const pairIndex = parseInt(target.getAttribute('data-pair-index') || '0');
                const mappingKey = this.getMappingKey(className);
                const mapping = this.mappings.get(mappingKey);
                if (mapping && mapping.sourceTargetPairs) {
                    mapping.sourceTargetPairs.splice(pairIndex, 1);
                    this.mappings.set(mappingKey, mapping);
                    this.refreshSourceTargetPairs(className);
                }
            });
        });

        // Handle pair source select changes
        const pairSourceSelects = this.dialog!.querySelectorAll('.pair-source-select');
        pairSourceSelects.forEach(select => {
            select.addEventListener('change', (e) => {
                const target = e.target as HTMLSelectElement;
                const className = target.getAttribute('data-class')!;
                const pairIndex = parseInt(target.getAttribute('data-pair-index') || '0');
                const sourceClass = target.value;
                const mappingKey = this.getMappingKey(className);
                const mapping = this.mappings.get(mappingKey);
                if (mapping && mapping.sourceTargetPairs && mapping.sourceTargetPairs[pairIndex]) {
                    mapping.sourceTargetPairs[pairIndex].sourceClass = sourceClass;
                    this.mappings.set(mappingKey, mapping);
                }
            });
        });

        // Handle pair target select changes
        const pairTargetSelects = this.dialog!.querySelectorAll('.pair-target-select');
        pairTargetSelects.forEach(select => {
            select.addEventListener('change', (e) => {
                const target = e.target as HTMLSelectElement;
                const className = target.getAttribute('data-class')!;
                const pairIndex = parseInt(target.getAttribute('data-pair-index') || '0');
                const targetClass = target.value;
                const mappingKey = this.getMappingKey(className);
                const mapping = this.mappings.get(mappingKey);
                if (mapping && mapping.sourceTargetPairs && mapping.sourceTargetPairs[pairIndex]) {
                    mapping.sourceTargetPairs[pairIndex].targetClass = targetClass;
                    this.mappings.set(mappingKey, mapping);
                }
            });
        });
    }

    private renderChildBindingEditor(container: Element | null | undefined, mapping: ShapeMapping | undefined): void {
        container?.replaceChildren();
        if (!container || !mapping || mapping.shapeConfig.type === 'arrow') return;

        const config = mapping.shapeConfig;
        const components = config.type === 'composite' ? config.components ?? [] : undefined;
        const details = document.createElement('details');
        details.className = 'mapping-child-bindings';
        const summary = document.createElement('summary');
        const fields = document.createElement('div');
        const childSelect = document.createElement('select');
        const partSelect = document.createElement('select');
        const modeSelect = document.createElement('select');
        const label = (name: string, select: HTMLSelectElement): HTMLLabelElement => {
            const field = document.createElement('label');
            field.append(name, select);
            fields.append(field);
            return field;
        };
        label('Child class', childSelect);
        const partLabel = label('Parent component', partSelect);
        partLabel.hidden = !components;
        label('Placement', modeSelect);
        details.append(summary, fields);
        container.append(details);

        const rules = new Map((mapping.childBindings ?? []).map(rule => [rule.childClass, rule]));
        const childClasses = [...new Set([...this.classNames, ...rules.keys()])].sort((a, b) => a.localeCompare(b));
        const updateChildOptions = (selectedClass = ''): void => {
            childSelect.replaceChildren(new Option('Select a child class', ''));
            childClasses.forEach(childClass => {
                childSelect.add(new Option(rules.has(childClass) ? `${childClass} (configured)` : childClass, childClass));
            });
            childSelect.value = selectedClass;
            summary.textContent = rules.size ? `Physically bind children (${rules.size})` : 'Physically bind children';
        };
        const updateModes = (value: string): void => {
            const part = partSelect.value === '' ? undefined : components?.[Number(partSelect.value)];
            const line = (components ? part?.type : config.type) === 'line';
            const hasPart = !components || (partSelect.value !== '' && !!part);
            modeSelect.replaceChildren(
                new Option('Default placement', ''),
                new Option('Unbound', 'none')
            );
            if (hasPart) {
                if (!line) modeSelect.add(new Option('Inside', 'inside'));
                modeSelect.add(new Option(line ? 'On line' : 'On edge', 'on'));
                if (!line) modeSelect.add(new Option('Inside or on edge', 'both'));
            }
            modeSelect.value = line && value && value !== 'none' ? 'on' : value;
            if (modeSelect.selectedIndex < 0) modeSelect.value = '';
            modeSelect.disabled = !childSelect.value;
        };
        const selectChild = (): void => {
            const rule = rules.get(childSelect.value);
            const partIndex = components?.findIndex((component, index) => !!rule && appliesToComponent(rule, component, index)) ?? -1;
            partSelect.replaceChildren(new Option('Select a component', ''));
            components?.forEach((component, index) =>
                partSelect.add(new Option(component.name || `Component ${index + 1}`, String(index)))
            );
            partSelect.value = partIndex >= 0 ? String(partIndex) : '';
            partSelect.disabled = !childSelect.value;
            updateModes(rule?.mode ?? '');
        };
        const updateRule = (): void => {
            const childClass = childSelect.value;
            const mode = modeSelect.value as ChildBindingMode | '';
            if (mode) {
                const componentIndex = Number(partSelect.value);
                const component = components?.[componentIndex];
                const rule: ChildBindingRule = { childClass, mode };
                if (components && partSelect.value && mode !== 'none') {
                    if (component?.id) rule.componentId = component.id;
                    else rule.componentIndex = componentIndex;
                }
                rules.set(childClass, rule);
            } else {
                rules.delete(childClass);
            }
            mapping.childBindings = [...rules.values()];
            updateChildOptions(childClass);
        };
        childSelect.addEventListener('change', selectChild);
        partSelect.addEventListener('change', () => {
            const mode = rules.get(childSelect.value)?.mode ?? '';
            updateModes(mode);
            if (mode && mode !== 'none') updateRule();
        });
        modeSelect.addEventListener('change', updateRule);
        updateChildOptions();
        selectChild();
    }

    private refreshSourceTargetPairs(className: string): void {
        const row = this.dialog!.querySelector(`[data-class-name="${className}"]`);
        if (!row) return;

        const mappingKey = this.getMappingKey(className);
        const mapping = this.mappings.get(mappingKey);
        const rootClassNames = this.getRootClassNames();
        const toolbar = (window as any).globalToolbar;
        const classInfoList = toolbar && toolbar.allClasses ? toolbar.allClasses : [];

        const arcContainer = row.querySelector('.arc-reference-mapping-container');
        if (arcContainer) {
            arcContainer.innerHTML = this.renderArcReferenceMapping(className, mapping ?? undefined, classInfoList);
            this.attachArcMappingEventListeners(className);
        }

        const pairsWrapper = row.querySelector('.source-target-pairs-wrapper');
        if (pairsWrapper) {
            pairsWrapper.innerHTML = this.renderSourceTargetPairsBlock(className, mapping ?? undefined, rootClassNames, classInfoList);
            this.attachPairEventListeners(className);
        }
    }

    private attachArcMappingEventListeners(className: string): void {
        const row = this.dialog!.querySelector(`[data-class-name="${className}"]`);
        if (!row) return;

        const mappingKey = this.getMappingKey(className);
        row.querySelectorAll('.arc-source-ref-select').forEach(select => {
            select.addEventListener('change', (e) => {
                const target = e.target as HTMLSelectElement;
                const mapping = this.mappings.get(mappingKey);
                if (mapping) {
                    mapping.sourceReferenceName = target.value || undefined;
                    this.mappings.set(mappingKey, mapping);
                }
            });
        });
        row.querySelectorAll('.arc-target-ref-select').forEach(select => {
            select.addEventListener('change', (e) => {
                const target = e.target as HTMLSelectElement;
                const mapping = this.mappings.get(mappingKey);
                if (mapping) {
                    mapping.targetReferenceName = target.value || undefined;
                    this.mappings.set(mappingKey, mapping);
                }
            });
        });
        row.querySelectorAll('.arc-source-type-select').forEach(select => {
            select.addEventListener('change', (e) => {
                const target = e.target as HTMLSelectElement;
                const mapping = this.mappings.get(mappingKey);
                if (mapping) {
                    mapping.sourceClass = target.value || undefined;
                    this.mappings.set(mappingKey, mapping);
                }
            });
        });
        row.querySelectorAll('.arc-target-type-select').forEach(select => {
            select.addEventListener('change', (e) => {
                const target = e.target as HTMLSelectElement;
                const mapping = this.mappings.get(mappingKey);
                if (mapping) {
                    mapping.targetClass = target.value || undefined;
                    this.mappings.set(mappingKey, mapping);
                }
            });
        });
    }

    private attachPairEventListeners(className: string): void {
        const row = this.dialog!.querySelector(`[data-class-name="${className}"]`);
        if (!row) return;

        const mappingKey = this.getMappingKey(className);

        // Add pair button (when pairs block is injected dynamically)
        const addPairBtn = row.querySelector('.add-source-target-pair-btn');
        if (addPairBtn) {
            addPairBtn.addEventListener('click', () => {
                const mapping = this.mappings.get(mappingKey);
                if (mapping) {
                    if (!mapping.sourceTargetPairs) {
                        mapping.sourceTargetPairs = [];
                    }
                    mapping.sourceTargetPairs.push({ sourceClass: '', targetClass: '' });
                    this.mappings.set(mappingKey, mapping);
                    this.refreshSourceTargetPairs(className);
                }
            });
        }

        // Remove pair buttons
        const removeBtns = row.querySelectorAll('.remove-pair-btn');
        removeBtns.forEach(btn => {
            btn.addEventListener('click', (e) => {
                const target = e.target as HTMLButtonElement;
                const pairIndex = parseInt(target.getAttribute('data-pair-index') || '0');
                const mappingKey = this.getMappingKey(className);
                const mapping = this.mappings.get(mappingKey);
                if (mapping && mapping.sourceTargetPairs) {
                    mapping.sourceTargetPairs.splice(pairIndex, 1);
                    this.mappings.set(mappingKey, mapping);
                    this.refreshSourceTargetPairs(className);
                }
            });
        });

        // Pair source selects
        const pairSourceSelects = row.querySelectorAll('.pair-source-select');
        pairSourceSelects.forEach(select => {
            select.addEventListener('change', (e) => {
                const target = e.target as HTMLSelectElement;
                const pairIndex = parseInt(target.getAttribute('data-pair-index') || '0');
                const sourceClass = target.value;
                const mappingKey = this.getMappingKey(className);
                const mapping = this.mappings.get(mappingKey);
                if (mapping && mapping.sourceTargetPairs && mapping.sourceTargetPairs[pairIndex]) {
                    mapping.sourceTargetPairs[pairIndex].sourceClass = sourceClass;
                    this.mappings.set(mappingKey, mapping);
                }
            });
        });

        // Pair target selects
        const pairTargetSelects = row.querySelectorAll('.pair-target-select');
        pairTargetSelects.forEach(select => {
            select.addEventListener('change', (e) => {
                const target = e.target as HTMLSelectElement;
                const pairIndex = parseInt(target.getAttribute('data-pair-index') || '0');
                const targetClass = target.value;
                const mappingKey = this.getMappingKey(className);
                const mapping = this.mappings.get(mappingKey);
                if (mapping && mapping.sourceTargetPairs && mapping.sourceTargetPairs[pairIndex]) {
                    mapping.sourceTargetPairs[pairIndex].targetClass = targetClass;
                    this.mappings.set(mappingKey, mapping);
                }
            });
        });
    }

    private updateMappingStatus(className: string, enumAttr?: string | null, enumValue?: string | null): void {
        const row = this.dialog!.querySelector(`[data-class-name="${className}"]`);
        if (!row) return;

        if (enumAttr && enumValue) {
            // Update submapping status
            const subSelect = row.querySelector(`select[data-enum-attr="${enumAttr}"][data-enum-value="${enumValue}"]`) as HTMLSelectElement;
            if (subSelect) {
                const subMappingKey = this.getMappingKey(className, enumAttr, enumValue);
                const subMapping = this.mappings.get(subMappingKey);
                const statusDiv = subSelect.parentElement?.parentElement?.querySelector('div[style*="padding: 6px"]') as HTMLElement;
                if (statusDiv) {
                    if (subMapping) {
                        statusDiv.style.background = '#d4edda';
                        statusDiv.style.color = '#155724';
                        statusDiv.textContent = '✓ Mapped';
                    } else {
                        statusDiv.style.background = '#fff3cd';
                        statusDiv.style.color = '#856404';
                        statusDiv.textContent = 'Uses base';
                    }
                }
            }
        } else {
            // Update base mapping status
            const statusDiv = row.querySelector('div[style*="padding: 8px"]') as HTMLElement;
            const baseMappingKey = this.getMappingKey(className);
            const mapping = this.mappings.get(baseMappingKey);

            if (statusDiv) {
                if (mapping) {
                    statusDiv.style.background = '#d4edda';
                    statusDiv.style.color = '#155724';
                    statusDiv.textContent = '✓ Mapped';
                } else {
                    statusDiv.style.background = '#f8d7da';
                    statusDiv.style.color = '#721c24';
                    statusDiv.textContent = 'Not mapped';
                }
            }

            this.refreshSourceTargetPairs(className);
        }
    }

    private async saveMappings(): Promise<void> {
        if (!this.actionDispatcher) {
            alert('Action dispatcher not available');
            return;
        }

        // Use serializeMappings to ensure all mappings are normalized (including arrowType)
        const json = this.serializeMappings();
        const parsed = JSON.parse(json);
        const mappingsArray = parsed.mappings;

        // Pretty-print for file saving
        const data = {
            version: '1.0',
            mappings: mappingsArray,
            savedAt: new Date().toISOString()
        };
        const prettyJson = JSON.stringify(data, null, 2);

        const defaultFilename = 'shape-mappings.json';
        const input = prompt('Enter filename for saving the shape mappings:', defaultFilename);
        if (input === null) {
            return;
        }
        const trimmed = input.trim();
        const filename = trimmed.length > 0 ? trimmed : defaultFilename;

        try {
            await this.actionDispatcher.dispatch(createSaveShapeMappingsAction(filename, prettyJson));
            alert(`Saved ${mappingsArray.length} shape mapping(s) to server folder 'samples/mappings/${filename}'.`);
        } catch (error) {
            console.error('Error saving shape mappings to server:', error);
            alert('Error saving shape mappings to server: ' + error);
        }
    }

    /**
     * Applies the current mapping model to the running editor without saving it to disk.
     * This sends the in-memory mappings to the server (ApplyShapeMappingsAction) only.
     */
    private async applyMappings(): Promise<void> {
        if (!this.actionDispatcher) {
            alert('Action dispatcher not available');
            return;
        }

        try {
            // Use current in-memory mappings; serialize and sync with server.
            await this.syncMappingsWithServer();
            alert(`Applied ${this.mappings.size} shape mapping(s) to the current editor session.`);
        } catch (error) {
            console.error('Error applying shape mappings to server:', error);
            alert('Error applying shape mappings: ' + error);
        }
    }

    public loadFromContent(content: string, autoMount = true, classNames?: string[], savedShapes?: Map<string, GraphicalElement>): void {
        try {
            const data = JSON.parse(content);
            if (data.mappings && Array.isArray(data.mappings)) {
                this.mappings.clear();

                // An Ecore selection takes precedence over the full metamodel and the global shape library.
                if (this.scope) {
                    this.classNames = [...this.scope.classNames];
                } else if (classNames) {
                    this.classNames = classNames;
                } else {
                    const toolbar: any = (window as any).globalToolbar;
                    this.classNames = toolbar && toolbar.getConcreteClasses ? toolbar.getConcreteClasses() : [];
                }

                // Set savedShapes if provided, otherwise get from editor
                if (this.scope) {
                    this.savedShapes = this.scope.shapes;
                } else if (savedShapes) {
                    this.savedShapes = new Map(
                        Array.from(savedShapes.entries()).map(([id, shape]) => {
                            const normalized: GraphicalElement = {
                                ...shape,
                                arrowType: shape.type === 'arrow'
                                    ? (shape.arrowType ?? 'filled-triangle')
                                    : undefined
                            };
                            return [id, normalized];
                        })
                    );
                } else {
                    const editor = (window as any).globalGraphicalModelEditor;
                    if (editor && editor.getSavedShapes) {
                        this.savedShapes = editor.getSavedShapes();
                    }
                }

                this.addMappingEntries(data.mappings);

                // Mark that mappings were just loaded to prevent overwriting in show()
                this.mappingsJustLoaded = true;

                // Recreate dialog to show updated mappings
                // Remove both backdrop and dialog if they exist
                if (this.backdrop && this.backdrop.parentNode) {
                    document.body.removeChild(this.backdrop);
                }
                if (this.dialog && this.dialog.parentNode) {
                    document.body.removeChild(this.dialog);
                }
                this.createDialog();
                if (autoMount) {
                    document.body.appendChild(this.backdrop!);
                    document.body.appendChild(this.dialog!);
                }
                this.syncMappingsWithServer().catch(() => undefined);

                // Update the edit button visibility in the sidebar
                const sidebar = (window as any).globalLeftSidebar;
                if (sidebar && sidebar.updateEditMappingButtonVisibility) {
                    sidebar.updateEditMappingButtonVisibility();
                }
            }
        } catch (error) {
            console.error('Error loading from content:', error);
            throw error;
        }
    }

    private loadMappingsFromFile(): void {
        const fileInput = document.createElement('input');
        fileInput.type = 'file';
        fileInput.accept = '.json';
        fileInput.style.display = 'none';

        fileInput.addEventListener('change', async (event) => {
            const target = event.target as HTMLInputElement;
            const file = target.files?.[0];
            if (!file) return;

            try {
                const content = await file.text();
                const data = JSON.parse(content);

                if (data.mappings && Array.isArray(data.mappings)) {
                    this.mappings.clear();
                    // Ensure we have the latest shapes before normalizing mappings
                    const editor = (window as any).globalGraphicalModelEditor;
                    if (!this.scope && editor && editor.getSavedShapes) {
                        this.savedShapes = editor.getSavedShapes();
                    }
                    this.addMappingEntries(data.mappings);

                    // Recreate dialog to show updated mappings
                    // Remove both backdrop and dialog if they exist
                    if (this.backdrop && this.backdrop.parentNode) {
                        document.body.removeChild(this.backdrop);
                    }
                    if (this.dialog && this.dialog.parentNode) {
                        document.body.removeChild(this.dialog);
                    }
                    this.createDialog();
                    document.body.appendChild(this.backdrop!);
                    document.body.appendChild(this.dialog!);

                    // Cache the loaded mapping model in the sidebar
                    const sidebar = (window as any).globalLeftSidebar;
                    if (sidebar && sidebar.addSavedMappingModel) {
                        sidebar.addSavedMappingModel(file.name, content);
                    }
                    await this.syncMappingsWithServer();

                    // Update the edit button visibility in the sidebar
                    // This will show the button since mappings have been loaded
                    if (sidebar && sidebar.updateEditMappingButtonVisibility) {
                        sidebar.updateEditMappingButtonVisibility();
                    }
                } else {
                    alert('Invalid mapping file format.');
                }
            } catch (error) {
                console.error('Error loading mappings:', error);
                alert('Error loading mappings: ' + error);
            }
        });

        document.body.appendChild(fileInput);
        fileInput.click();
        document.body.removeChild(fileInput);
    }

    private loadMappings(syncWithServer = true): void {
        try {
            const stored = localStorage.getItem(this.mappingStorageKey);
            if (stored) {
                const data = JSON.parse(stored);
                if (data.mappings && Array.isArray(data.mappings)) {
                    this.mappings.clear();
                    // Ensure we have the latest shapes before normalizing mappings
                    const editor = (window as any).globalGraphicalModelEditor;
                    if (!this.scope && editor && editor.getSavedShapes) {
                        this.savedShapes = editor.getSavedShapes();
                    }
                    this.addMappingEntries(data.mappings);
                    if (syncWithServer) {
                        this.syncMappingsWithServer(this.scope ? undefined : JSON.stringify(data)).catch(() => undefined);
                    }
                }
            }
        } catch (error) {
            console.error('Error loading mappings from localStorage:', error);
        }
    }

    public getMappings(): Map<string, ShapeMapping> {
        return this.mappings;
    }

    public async applyGraphicalClassSelection(): Promise<void> {
        if (!this.scope) return;
        // Keep stored mappings available when a class is unchecked and later selected again.
        this.loadMappings(false);
        await this.syncMappingsWithServer();
    }

    public adoptProjectMappings(mappings: ShapeMapping[], shapes: Map<string, GraphicalElement>, classNames: string[]): void {
        this.savedShapes = this.scope?.shapes ?? shapes;
        this.classNames = this.scope ? [...this.scope.classNames] : classNames;
        this.mappings.clear();
        this.addMappingEntries(mappings);
        this.mappingsJustLoaded = false;
        try {
            localStorage.setItem(this.mappingStorageKey, this.serializeMappings());
        } catch (error) {
            console.warn('Could not store the imported project mappings:', error);
        }
    }

    /**
     * Refresh mapped shape snapshots after the graphical model is edited and apply
     * them to the running server. Mappings keep a shapeConfig snapshot because the
     * server does not load the graphical-model file directly.
     */
    public async refreshShapeConfigs(savedShapes: Map<string, GraphicalElement>, appliedProfile = false): Promise<number> {
        if (this.scope && !appliedProfile) return 0;
        this.savedShapes = new Map(this.scope?.shapes ?? savedShapes);
        let refreshed = 0;

        this.mappings.forEach((mapping, key) => {
            const shape = this.savedShapes.get(mapping.shapeId);
            if (!shape) {
                return;
            }

            this.mappings.set(key, {
                ...mapping,
                shapeName: shape.name,
                shapeConfig: this.createShapeConfig(shape)
            });
            refreshed++;
        });

        if (refreshed > 0) {
            const content = this.serializeMappings();
            if (this.scope) {
                try {
                    localStorage.setItem(this.mappingStorageKey, content);
                } catch (error) {
                    console.warn('Could not store the updated graphical profile mappings:', error);
                }
            }
            await this.syncMappingsWithServer(content);
        }
        return refreshed;
    }

    private serializeMappings(): string {
        // Re-normalize all mappings before serializing to ensure arrowType is up-to-date
        const editor = (window as any).globalGraphicalModelEditor;
        if (!this.scope && editor && editor.getSavedShapes) {
            this.savedShapes = editor.getSavedShapes();
        }
        const mappingsArray = Array.from(this.mappings.values()).map((mapping, index) =>
            this.normalizeMapping(mapping, index)
        );
        return JSON.stringify({
            version: '1.0',
            mappings: mappingsArray,
            savedAt: new Date().toISOString()
        });
    }

    private async syncMappingsWithServer(payload?: string): Promise<void> {
        if (!this.actionDispatcher) return;
        const content = payload ?? this.serializeMappings();
        try {
            await this.actionDispatcher.dispatch(createApplyShapeMappingsAction(content));
        } catch (error) {
            console.warn('Failed to sync shape mappings with server:', error);
        }
    }

    public hide(): void {
        // Save to localStorage before hiding
        try {
            const mappingsArray = Array.from(this.mappings.values());
            const data = {
                version: '1.0',
                mappings: mappingsArray,
                savedAt: new Date().toISOString()
            };
            localStorage.setItem(this.mappingStorageKey, JSON.stringify(data));

            // Update the edit button visibility in the sidebar
            const sidebar = (window as any).globalLeftSidebar;
            if (sidebar && sidebar.updateEditMappingButtonVisibility) {
                sidebar.updateEditMappingButtonVisibility();
            }
        } catch (error) {
            console.error('Error saving mappings to localStorage:', error);
        }

        if (this.backdrop && this.backdrop.parentNode) {
            document.body.removeChild(this.backdrop);
        }
        if (this.dialog && this.dialog.parentNode) {
            document.body.removeChild(this.dialog);
        }
        this.backdrop = null;
        this.dialog = null;
    }

    private normalizeMapping(mapping: ShapeMapping, index = 0): ShapeMapping {
        if (!mapping) {
            return mapping;
        }

        // Migrate old format (sourceClass/targetClass) to new format (sourceTargetPairs)
        let sourceTargetPairs = mapping.sourceTargetPairs;
        if (!sourceTargetPairs && (mapping as any).sourceClass && (mapping as any).targetClass) {
            // Convert old single pair format to new array format
            sourceTargetPairs = [{
                sourceClass: (mapping as any).sourceClass,
                targetClass: (mapping as any).targetClass
            }];
        }

        const currentShape = mapping.shapeId ? this.savedShapes.get(mapping.shapeId) : undefined;
        const normalized: ShapeMapping = {
            ...mapping,
            shapeName: currentShape?.name || mapping.shapeName || `Shape ${index + 1}`,
            shapeConfig: currentShape
                ? this.createShapeConfig(currentShape)
                : this.normalizeShapeConfig(mapping.shapeConfig, mapping.shapeId),
            sourceReferenceName: mapping.sourceReferenceName,
            targetReferenceName: mapping.targetReferenceName,
            sourceClass: mapping.sourceClass,
            targetClass: mapping.targetClass,
            sourceTargetPairs: sourceTargetPairs
        };

        return normalized;
    }

    private createShapeConfig(shape: GraphicalElement): ShapeMapping['shapeConfig'] {
        return {
            name: shape.name,
            type: shape.type,
            width: shape.width,
            height: shape.height,
            cornerRadius: shape.cornerRadius,
            roundedCorners: shape.roundedCorners,
            resizeHorizontal: shape.resizeHorizontal !== false,
            resizeVertical: shape.resizeVertical !== false,
            childBinding: shape.childBinding,
            laneLayout: shape.laneLayout,
            laneLayoutBand: shape.laneLayoutBand,
            connectionPoints: shape.connectionPoints,
            color: shape.color,
            fillColor: shape.fillColor,
            filled: shape.filled,
            lineThickness: shape.lineThickness,
            lineStyle: shape.lineStyle,
            arrowType: shape.type === 'arrow'
                ? (shape.arrowType ?? 'filled-triangle')
                : undefined,
            startMarker: shape.type === 'arrow' ? shape.startMarker : undefined,
            svgContent: shape.type === 'custom-svg' ? shape.svgContent : undefined,
            components: shape.type === 'composite' ? shape.components : undefined
        };
    }

    private normalizeShapeConfig(config: ShapeMapping['shapeConfig'], shapeId?: string): ShapeMapping['shapeConfig'] {
        if (!config) {
            return {
                name: 'Shape',
                type: 'rectangle',
                width: 100,
                height: 80,
                resizeHorizontal: true,
                resizeVertical: true,
                color: '#333333',
                fillColor: '#E3F2FD',
                filled: false,
                lineThickness: 2,
                lineStyle: 'solid'
            };
        }
        const normalized = {
            ...config,
            // Ensure filled is set (default to false if not specified)
            filled: config.filled !== undefined ? config.filled : false,
            resizeHorizontal: config.resizeHorizontal !== false,
            resizeVertical: config.resizeVertical !== false,
            // Preserve svgContent if it exists (for custom-svg shapes)
            svgContent: config.svgContent,
            components: config.components
        } as ShapeMapping['shapeConfig'];
        if (normalized.type === 'arrow') {
            // If arrowType is missing, try to get it from the current shape definition
            if (!normalized.arrowType && this.savedShapes.size > 0) {
                // Find the shape by matching shapeId (from mapping) or shapeName
                let foundShape: GraphicalElement | undefined;
                if (shapeId) {
                    foundShape = this.savedShapes.get(shapeId);
                }
                if (!foundShape) {
                    // Try to find by name
                    for (const shape of this.savedShapes.values()) {
                        if (shape.name === normalized.name && shape.type === 'arrow') {
                            foundShape = shape;
                            break;
                        }
                    }
                }
                if (foundShape && foundShape.type === 'arrow' && foundShape.arrowType) {
                    normalized.arrowType = foundShape.arrowType;
                }
            }
            // Always ensure arrowType is set (don't allow undefined)
            normalized.arrowType = normalized.arrowType ?? 'filled-triangle';
        } else {
            // Remove arrowType for non-arrow shapes
            delete (normalized as any).arrowType;
        }

        return normalized;
    }
}

