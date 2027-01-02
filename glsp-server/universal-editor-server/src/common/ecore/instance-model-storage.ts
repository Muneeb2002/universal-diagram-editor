/**
 * @author Abigail Sotomayor <s205720@dtu.dk>
 */
import { injectable, inject } from 'inversify';
import { randomUUID } from 'node:crypto';
import type { Dimension, Point } from '@eclipse-glsp/protocol';
import { EcoreInstance, InstanceModel, InstanceFactory } from './instance-model-types';
import { MetamodelRegistry } from './metamodel-registry';
import { isDiagramText } from './diagram-text';
import { readDiagramTextStyle } from './diagram-text-style';
import { isEAttribute, isEEnum, isEReference } from './ecore-types';
import {
    appliesToComponent, ChildBindingMode, ChildBindingRule, growShapeComponent, resolveShapeComponents,
    ShapeComponent, ShapeConfig, ShapeMapping, ShapeMappingStorage
} from './shape-mapping-storage';
import type { CreationContainerPath } from './ecore-actions';
import type { ConnectionAnchor } from './instance-connection-actions';
import { readRoutingPoints } from './instance-routing-points';
import * as path from 'path';
import * as fs from 'fs';

const BPMN_COMMON_PACKAGE = 'http://www.omg.org/spec/BPMN/20100524/MODEL-XMI/common';

interface PlacementBinding {
    config: ShapeConfig;
    rule?: ChildBindingRule;
}

interface PlacementResult {
    position: Point;
    growth?: { axis: 'width' | 'height'; amount: number };
}

interface DiagramTopology {
    bpmn: boolean;
    containers: Map<string, EcoreInstance>;
    contained: Map<string, EcoreInstance[]>;
    diagramParents: Map<string, EcoreInstance | undefined>;
    diagramChildren: Map<string, EcoreInstance[]>;
}

/**
 * Storage and management for Ecore instance models.
 */
@injectable()
export class InstanceModelStorage {
    private readonly instanceModels = new Map<string, InstanceModel>();
    private readonly activeDiagramIds = new Map<string, string>();
    private instanceFactory: InstanceFactory = new InstanceFactory();
    private diagramTopology?: DiagramTopology;

    @inject(MetamodelRegistry)
    protected metamodelRegistry: MetamodelRegistry;

    @inject(ShapeMappingStorage)
    protected shapeMappingStorage: ShapeMappingStorage;


    createInstanceModel(metamodelKey: string, name = 'Diagram 1'): InstanceModel {
        if (!this.metamodelRegistry.hasMetamodel(metamodelKey)) {
            throw new Error(`Metamodel with key '${metamodelKey}' not found`);
        }

        const instanceModel: InstanceModel = {
            diagramId: randomUUID(),
            diagramName: name,
            metamodelKey,
            instances: new Map(),
            rootInstances: new Set(),
            diagramTexts: []
        };

        this.installPreparedInstanceModel(instanceModel);
        return instanceModel;
    }

    getInstanceModel(metamodelKey: string): InstanceModel | undefined {
        const id = this.activeDiagramIds.get(metamodelKey);
        return id ? this.instanceModels.get(id) : undefined;
    }

    getInstanceDiagrams(): InstanceModel[] {
        const key = this.metamodelRegistry.getActiveMetamodelKey();
        return [...this.instanceModels.values()].filter(model => model.metamodelKey === key);
    }

    openInstanceDiagram(id: string): void {
        const model = this.instanceModels.get(id);
        if (!model || model.metamodelKey !== this.metamodelRegistry.getActiveMetamodelKey()) {
            throw new Error('This diagram is unavailable in the active metamodel.');
        }
        this.activeDiagramIds.set(model.metamodelKey, id);
    }

    getActiveInstanceModel(): InstanceModel | undefined {
        const activeKey = this.metamodelRegistry.getActiveMetamodelKey();
        if (!activeKey) {
            return undefined;
        }
        return this.getInstanceModel(activeKey);
    }

    getOrCreateActiveInstanceModel(): InstanceModel {
        const activeKey = this.metamodelRegistry.getActiveMetamodelKey();
        if (!activeKey) {
            throw new Error('No active metamodel set');
        }

        let instanceModel = this.getInstanceModel(activeKey);
        if (!instanceModel) {
            instanceModel = this.createInstanceModel(activeKey);
        }

        return instanceModel;
    }

    ensureRootContainers(): void {
        const activeKey = this.metamodelRegistry.getActiveMetamodelKey();
        if (!activeKey) {
            return;
        }

        const instanceModel = this.getOrCreateActiveInstanceModel();
        const classes = this.metamodelRegistry.getAllEClasses();

        for (const eClass of classes) {
            const className = eClass.get ? eClass.get('name') : eClass.name;
            if (!className) {
                continue;
            }
            const isAbstract = eClass.get ? eClass.get('abstract') : eClass.abstract;
            const isInterface = eClass.get ? eClass.get('interface') : eClass.interface;
            if (isAbstract || isInterface || !this.hasContainmentReferences(eClass) || this.findRootInstance(className, instanceModel)) {
                continue;
            }
            const incoming = this.findIncomingContainmentRequirements(className);
            if (incoming.length > 0) {
                continue;
            }

            const rootInstance = this.instanceFactory.createInstance(
                className,
                activeKey,
                { x: 0, y: 0 },
                { hidden: true, isRoot: true }
            );
            this.initializeAttributes(rootInstance, eClass);
            rootInstance.size = { width: 0, height: 0 };

            instanceModel.instances.set(rootInstance.id, rootInstance);
            instanceModel.rootInstances.add(rootInstance.id);
        }
    }

    private hasContainmentReferences(eClass: any): boolean {
        const eReferences = eClass.get ? eClass.get('eReferences') : eClass.eReferences;
        if (!eReferences) {
            return false;
        }

        let refs: any[] = [];
        if (Array.isArray(eReferences)) {
            refs = eReferences;
        } else if (eReferences.forEach) {
            eReferences.forEach((ref: any) => refs.push(ref));
        }

        for (const ref of refs) {
            const containment = ref.get ? ref.get('containment') : ref.containment;
            if (containment === true) {
                return true;
            }
        }

        return false;
    }

    createInstance(
        eClassName: string,
        position?: { x: number; y: number },
        opts?: {
            containerInstanceId?: string;
            containmentReferenceName?: string;
            placementReferenceName?: string;
            placementTargetId?: string;
            defaultContainerPath?: CreationContainerPath;
            graphicalClasses?: string[];
            initialReferences?: Record<string, string>;
            useDiagramPosition?: boolean;
            skipRootSetup?: boolean;
            skipLayout?: boolean;
        }
    ): EcoreInstance {
        const activeKey = this.metamodelRegistry.getActiveMetamodelKey();
        if (!activeKey) {
            throw new Error('No active metamodel set');
        }

        const eClass = this.metamodelRegistry.findEClass(eClassName);
        if (!eClass) {
            throw new Error(`EClass '${eClassName}' not found in active metamodel`);
        }

        if (eClass.abstract || eClass.interface) {
            throw new Error(`Cannot instantiate abstract class or interface '${eClassName}'`);
        }

        if (!opts?.skipRootSetup) this.ensureRootContainers();
        const instanceModel = this.getOrCreateActiveInstanceModel();
        let containerInstanceId = opts?.containerInstanceId;
        let containmentReferenceName = opts?.containmentReferenceName;
        const graphicalClasses = opts?.graphicalClasses ? new Set(opts.graphicalClasses) : undefined;
        if (graphicalClasses && !graphicalClasses.has(eClassName)) {
            throw new Error(`'${eClassName}' is outside the selected graphical model.`);
        }
        const explicitFlowContainer = opts?.initialReferences && eClassName === 'SequenceFlow' && containmentReferenceName === 'flowElements';
        const bpmnPlacement = explicitFlowContainer ? undefined : this.getBpmnCreationPlacement(eClassName, containerInstanceId, graphicalClasses);
        const defaultPath = opts?.defaultContainerPath;
        const incomingContainments = this.findIncomingContainmentRequirements(eClassName);
        // A class targeted by a composition belongs to one of those containers even when the
        // container reference itself is optional (lowerBound 0). The lower bound describes how
        // many children the container needs; it does not make a contained child a valid root.
        const mustBeContained = incomingContainments.length > 0;
        const allFeatures = this.collectAllStructuralFeatures(eClass);
        const requiredPlacementRefs = allFeatures.filter(isEReference).filter((ref: any) => {
            const containment = ref.containment ?? ref.get?.('containment') ?? false;
            const lower = ref.lowerBound ?? ref.get?.('lowerBound') ?? 0;
            const upper = ref.upperBound ?? ref.get?.('upperBound') ?? 1;
            return !containment && lower > 0 && upper === 1;
        });
        const hasPlacement = !!opts?.placementReferenceName && !!opts?.placementTargetId;
        if (!!opts?.placementReferenceName !== !!opts?.placementTargetId) {
            throw new Error('Both placementReferenceName and placementTargetId are required for placement.');
        }
        if (requiredPlacementRefs.length === 1 && !hasPlacement) {
            const requiredName = requiredPlacementRefs[0].name || requiredPlacementRefs[0].get?.('name');
            if (!opts?.initialReferences?.[requiredName]) {
                throw new Error(`Creating '${eClassName}' requires selecting a target for '${requiredName}'.`);
            }
        }
        if (!bpmnPlacement && !defaultPath && hasPlacement && !containerInstanceId && !containmentReferenceName && incomingContainments.length > 0) {
            const defaultContainer = this.findDefaultContainer(incomingContainments, instanceModel);
            if (defaultContainer) {
                containerInstanceId = defaultContainer.instance.id;
                containmentReferenceName = defaultContainer.referenceName;
            }
        }
        if (!bpmnPlacement && !defaultPath && mustBeContained && (!containerInstanceId || !containmentReferenceName)) {
            const defaultContainer = this.findDefaultContainer(incomingContainments, instanceModel);
            if (defaultContainer) {
                containerInstanceId = defaultContainer.instance.id;
                containmentReferenceName = defaultContainer.referenceName;
            }
        }
        if (!bpmnPlacement && !defaultPath && mustBeContained && (!containerInstanceId || !containmentReferenceName)) {
            const refs = incomingContainments
                .map(r => `${r.containerClassName}.${r.referenceName}[${r.lowerBound}..${this.boundToString(r.upperBound)}]`)
                .join(', ');
            throw new Error(
                `Instances of '${eClassName}' must be contained. Provide containerInstanceId and containmentReferenceName (one of: ${refs}).`
            );
        }

        const instance = this.instanceFactory.createInstance(eClassName, activeKey, position);

        this.initializeAttributes(instance, eClass);

        instanceModel.instances.set(instance.id, instance);
        const createdContainers: string[] = [];

        try {
            if (bpmnPlacement) {
                this.attachBpmnInstance(instance, bpmnPlacement.parent, instanceModel, createdContainers, opts?.skipLayout || opts?.useDiagramPosition);
            } else if (defaultPath) {
                if (!containmentReferenceName) {
                    throw new Error('A default container path requires a containment reference.');
                }
                const selectedContainer = containerInstanceId ? this.getInstance(containerInstanceId) : undefined;
                if (containerInstanceId && (!selectedContainer || selectedContainer.hidden)) {
                    throw new Error('Select a visible container on the diagram.');
                }
                const hiddenClasses = [
                    ...(selectedContainer ? [] : [defaultPath.rootClass]),
                    ...defaultPath.steps.map(step => step.className)
                ];
                if (hiddenClasses.some(name => graphicalClasses?.has(name))) {
                    throw new Error('Select the graphical container before creating its child.');
                }
                containerInstanceId = this.prepareDefaultContainer(
                    defaultPath, containmentReferenceName, eClassName, instanceModel, createdContainers, selectedContainer
                ).id;
            }
            if (!bpmnPlacement && containerInstanceId && containmentReferenceName) {
                const containerInstance = this.getInstance(opts?.containerInstanceId ?? containerInstanceId);
                if (!opts?.skipLayout && !opts?.useDiagramPosition && containerInstance && !containerInstance.hidden && containerInstance.position) {
                    const existingChildrenCount = this.getDiagramChildren(containerInstance.id).length;

                    instance.position = {
                        x: 10 + (existingChildrenCount % 4) * 120,
                        y: 10 + Math.floor(existingChildrenCount / 4) * 100
                    };
                }

                this.createReference(containerInstanceId, containmentReferenceName, instance.id);
            } else if (!bpmnPlacement) {
                instanceModel.rootInstances.add(instance.id);
            }

            if (hasPlacement) {
                this.createReference(instance.id, opts!.placementReferenceName!, opts!.placementTargetId!);
                const target = this.getInstance(opts!.placementTargetId!);
                if (!target) {
                    throw new Error(`Placement target '${opts!.placementTargetId}' not found.`);
                }
                const sourceConfig = this.shapeMappingStorage.getMapping(eClassName)?.shapeConfig;
                const targetConfig = this.shapeMappingStorage.getMapping(target.eClassName)?.shapeConfig;
                const sourceWidth = instance.size?.width ?? sourceConfig?.width ?? 20;
                const targetWidth = target.size?.width ?? targetConfig?.width ?? 120;
                instance.position = {
                    x: (target.position?.x ?? 0) + targetWidth / 2 - sourceWidth / 2,
                    y: position?.y ?? instance.position?.y ?? (target.position?.y ?? 0)
                };
            }

            for (const [refName, targetId] of Object.entries(opts?.initialReferences ?? {})) {
                this.createReference(instance.id, refName, targetId);
            }

            if (opts?.skipLayout) return instance;

            if (position && opts?.useDiagramPosition && !(bpmnPlacement && ['Participant', 'Lane'].includes(eClassName))) {
                let localX = position.x;
                let localY = position.y;
                const visited = new Set([instance.id]);
                let parent = this.getDiagramParent(instance.id);
                while (parent && !visited.has(parent.id)) {
                    visited.add(parent.id);
                    localX -= parent.position?.x ?? 0;
                    localY -= parent.position?.y ?? 0;
                    parent = this.getDiagramParent(parent.id);
                }
                const size = this.getMappedSize(instance);
                instance.position = { x: localX - size.width / 2, y: localY - size.height / 2 };
            }

            const stackedPool = instance.eClassName === 'Lane' && bpmnPlacement?.parent &&
                this.getStackedBpmnPool(instance);
            if (stackedPool) {
                this.layoutStackedPool(stackedPool, this.getStackedLanes(stackedPool));
            } else if ((bpmnPlacement || defaultPath) && instance.eClassName !== 'SequenceFlow') {
                this.expandDiagramContainersFor(instance);
            }
            const constrained = this.constrainInstanceBounds(instance.id, instance.position, instance.size);
            instance.position = constrained.position;
            instance.size = constrained.size;
        } catch (error) {
            this.deleteInstance(instance.id);
            createdContainers.reverse().forEach(id => this.deleteInstance(id));
            throw error;
        }

        return instance;
    }

    /** Stage connected creation so a failed endpoint or edge leaves the original diagram intact. */
    withInstanceModelCopy<T>(commit: boolean, operation: () => T): T {
        const model = this.getActiveInstanceModel();
        if (!model) throw new Error('No active instance diagram.');
        const factory = this.instanceFactory;
        const copy = structuredClone(model);
        this.instanceFactory = factory.copy();
        this.instanceModels.set(model.diagramId, copy);
        let completed = false;
        try {
            const result = operation();
            completed = true;
            return result;
        } finally {
            if (!commit || !completed) {
                this.instanceModels.set(model.diagramId, model);
                this.instanceFactory = factory;
            }
        }
    }

    getReferenceFeatures(className: string): Array<{
        name: string; type: string; containment: boolean; lowerBound: number; upperBound: number;
    }> {
        const eClass = this.metamodelRegistry.findEClass(className);
        return this.collectAllStructuralFeatures(eClass).filter(isEReference).reverse().map(ref => {
            const type = ref.get ? ref.get('eType') : ref.eType;
            return {
                name: ref.get ? ref.get('name') : ref.name,
                type: typeof type === 'string' ? type : type?.get ? type.get('name') : type?.name,
                containment: (ref.get ? ref.get('containment') : ref.containment) === true,
                lowerBound: (ref.get ? ref.get('lowerBound') : ref.lowerBound) ?? 0,
                upperBound: (ref.get ? ref.get('upperBound') : ref.upperBound) ?? 1
            };
        });
    }

    checkRequiredReferences(instance: EcoreInstance): void {
        const missing = this.getReferenceFeatures(instance.eClassName).find(ref =>
            this.countRefValue(instance.references.get(ref.name)) < ref.lowerBound
        );
        if (missing) throw new Error(`'${instance.eClassName}' requires a value for '${missing.name}'.`);
    }

    private usesBpmnMetamodel(): boolean {
        return this.diagramTopology?.bpmn ?? !!this.metamodelRegistry.findEPackage(BPMN_COMMON_PACKAGE);
    }

    private getBpmnCreationPlacement(
        className: string, selectedId?: string, graphicalClasses?: ReadonlySet<string>
    ): { parent?: EcoreInstance } | undefined {
        if (!this.usesBpmnMetamodel()) return undefined;
        if (className === 'Participant') {
            if (selectedId) throw new Error('Clear the selected container before creating a pool.');
            return {};
        }

        const isLane = className === 'Lane';
        if (!isLane && className !== 'SequenceFlow' && !this.isSubtypeOf(className, 'FlowNode')) return undefined;
        const parent = selectedId ? this.getInstance(selectedId) : undefined;
        const laneIsHidden = graphicalClasses ? !graphicalClasses.has('Lane') : false;
        const parentClass = isLane || laneIsHidden ? 'Participant' : 'Lane';
        if (!parent || parent.hidden || parent.eClassName !== parentClass) {
            throw new Error(`Select a ${parentClass === 'Participant' ? 'pool' : 'lane'} before creating a ${className}.`);
        }
        if (parentClass === 'Lane' && !this.getBpmnPoolForLane(parent)) {
            throw new Error('The selected lane must belong to a pool before adding flow elements.');
        }
        return { parent };
    }

    private attachBpmnInstance(
        instance: EcoreInstance, parent: EcoreInstance | undefined, model: InstanceModel, created: string[], skipNodeGrid = false
    ): void {
        if (!parent) {
            const otherPools = this.getAllInstances().filter(pool =>
                pool.id !== instance.id && pool.eClassName === 'Participant' && !pool.hidden);
            if (otherPools.length) {
                instance.position = {
                    x: instance.position?.x ?? 50,
                    y: Math.max(...otherPools.map(pool =>
                        (pool.position?.y ?? 0) + (pool.size?.height ?? this.getMappedSize(pool).height))) + 35
                };
            }
            const collaboration = this.prepareDefaultContainer({
                rootClass: 'Definitions',
                steps: [{ referenceName: 'rootElements', className: 'Collaboration' }]
            }, 'participants', 'Participant', model, created);
            this.createReference(collaboration.id, 'participants', instance.id);
            this.getOrCreateBpmnPoolProcess(instance, model, created);
            return;
        }

        if (instance.eClassName === 'Lane') {
            const siblings = this.getDiagramChildren(parent.id);
            const laneSet = this.getOrCreateBpmnLaneSet(parent, model, created);
            const padding = this.getStackedBpmnPool(parent) ? 0 : 10;
            instance.position = {
                x: padding ? 32 : this.getPoolBandWidth(parent),
                y: siblings.reduce((bottom, lane) => Math.max(bottom, (lane.position?.y ?? 0) +
                    (lane.size?.height ?? this.getMappedSize(lane).height) + padding), padding)
            };
            this.createReference(laneSet.id, 'lanes', instance.id);
        } else {
            let lane = parent;
            if (parent.eClassName === 'Participant') {
                const laneSet = this.getOrCreateBpmnLaneSet(parent, model, created);
                lane = this.getReferenceTargets(laneSet, 'lanes').find(target => target.hidden)
                    ?? this.createBpmnContainer('Lane', laneSet, 'lanes', model, created);
            }
            const process = this.getBpmnLaneProcess(lane);
            if (!process) throw new Error('The lane must belong to a process.');
            this.createReference(process.id, 'flowElements', instance.id);
            if (instance.eClassName !== 'SequenceFlow') {
                if (!skipNodeGrid) {
                    const siblings = this.getDiagramChildren(parent.id);
                    instance.position = {
                        x: 36 + (siblings.length % 4) * 145,
                        y: 20 + Math.floor(siblings.length / 4) * 85
                    };
                }
                this.createReference(lane.id, 'flowNodeRefs', instance.id);
            }
        }
    }

    private getOrCreateBpmnLaneSet(pool: EcoreInstance, model: InstanceModel, created: string[]): EcoreInstance {
        const process = this.getOrCreateBpmnPoolProcess(pool, model, created);
        return this.getReferenceTargets(process, 'laneSets').find(target => target.eClassName === 'LaneSet')
            ?? this.createBpmnContainer('LaneSet', process, 'laneSets', model, created);
    }

    private getOrCreateBpmnPoolProcess(pool: EcoreInstance, model: InstanceModel, created: string[]): EcoreInstance {
        const process = this.getReferenceTargets(pool, 'processRef').find(target => target.eClassName === 'Process');
        if (process) return process;
        const collaboration = this.getContainingInstance(pool.id);
        const definitions = collaboration && this.getContainingInstance(collaboration.id);
        if (definitions?.eClassName !== 'Definitions') {
            throw new Error('The pool must belong to a collaboration in Definitions.');
        }
        const createdProcess = this.createBpmnContainer('Process', definitions, 'rootElements', model, created);
        this.createReference(pool.id, 'processRef', createdProcess.id);
        return createdProcess;
    }

    private createBpmnContainer(
        className: string, parent: EcoreInstance, referenceName: string, model: InstanceModel, created: string[]
    ): EcoreInstance {
        const eClass = this.metamodelRegistry.findEClass(className);
        if (!eClass) throw new Error(`The BPMN metamodel is missing '${className}'.`);
        const instance = this.instanceFactory.createInstance(className, model.metamodelKey, { x: 0, y: 0 }, { hidden: true });
        this.initializeAttributes(instance, eClass);
        model.instances.set(instance.id, instance);
        created.push(instance.id);
        this.createReference(parent.id, referenceName, instance.id);
        return instance;
    }

    private getReferenceTargets(instance: EcoreInstance, name: string): EcoreInstance[] {
        const value = instance.references.get(name);
        const ids = Array.isArray(value) ? value : value ? [value] : [];
        return ids.map(id => this.getInstance(id)).filter((target): target is EcoreInstance => !!target);
    }

    private getBpmnLaneProcess(lane: EcoreInstance): EcoreInstance | undefined {
        const laneSet = this.getContainingInstance(lane.id);
        const process = laneSet?.eClassName === 'LaneSet' ? this.getContainingInstance(laneSet.id) : undefined;
        return process?.eClassName === 'Process' ? process : undefined;
    }

    private getBpmnPoolForLane(lane: EcoreInstance): EcoreInstance | undefined {
        const process = this.getBpmnLaneProcess(lane);
        return process && this.getAllInstances().find(candidate =>
            candidate.eClassName === 'Participant' && !candidate.hidden && candidate.references.get('processRef') === process.id
        );
    }

    private getBpmnDiagramChildren(instance: EcoreInstance): EcoreInstance[] {
        if (instance.eClassName === 'Participant') {
            return this.getReferenceTargets(instance, 'processRef')
                .flatMap(process => this.getReferenceTargets(process, 'laneSets'))
                .flatMap(laneSet => this.getReferenceTargets(laneSet, 'lanes'))
                .flatMap(lane => lane.hidden ? this.getBpmnDiagramChildren(lane) : [lane]);
        }
        return instance.eClassName === 'Lane' ? this.getReferenceTargets(instance, 'flowNodeRefs').filter(node => !node.hidden) : [];
    }

    getStackedBpmnPool(instance: EcoreInstance): EcoreInstance | undefined {
        if (instance.hidden || (instance.eClassName !== 'Lane' && instance.eClassName !== 'Participant') ||
            !this.usesBpmnMetamodel()) return undefined;
        const pool = instance.eClassName === 'Lane' ? this.getBpmnPoolForLane(instance) : instance;
        return pool && this.shapeMappingStorage.getMapping(pool.eClassName)?.shapeConfig.laneLayout === 'stack' ? pool : undefined;
    }

    private getStackedLanes(pool: EcoreInstance): EcoreInstance[] {
        return this.getBpmnDiagramChildren(pool)
            .filter(child => child.eClassName === 'Lane' && this.getBpmnPoolForLane(child)?.id === pool.id)
            .sort((a, b) => (a.position?.y ?? 0) - (b.position?.y ?? 0));
    }

    private getPoolBandWidth(pool: EcoreInstance): number {
        const config = this.shapeMappingStorage.getMapping(pool.eClassName)?.shapeConfig;
        const index = config?.components?.findIndex(component => component.id === config.laneLayoutBand) ?? -1;
        const band = config?.components?.[index];
        if (!band || !config?.laneLayoutBand) return 0;
        const bounds = pool.componentBounds?.[index] ?? band;
        return Math.max(0, bounds.x + bounds.width);
    }

    private getLaneMinimumSize(lane: EcoreInstance): { width: number; height: number } {
        let width = 1;
        let height = 24;
        for (const child of this.getDiagramChildren(lane.id)) {
            if (!this.childContributesToContainerSize(lane, child)) continue;
            const size = child.size ?? this.getMappedSize(child);
            width = Math.max(width, (child.position?.x ?? 0) + size.width);
            height = Math.max(height, (child.position?.y ?? 0) + size.height);
        }
        return { width, height };
    }

    private layoutStackedPool(pool: EcoreInstance, lanes: readonly EcoreInstance[]): void {
        if (!lanes.length) return;
        const bandWidth = this.getPoolBandWidth(pool);
        const poolSize = pool.size ?? this.getMappedSize(pool);
        const minimums = lanes.map(lane => this.getLaneMinimumSize(lane));
        const width = Math.max(poolSize.width - bandWidth, ...minimums.map(size => size.width));
        const heights = lanes.map((lane, index) =>
            Math.max(minimums[index].height, lane.size?.height ?? this.getMappedSize(lane).height));
        const totalHeight = heights.reduce((sum, height) => sum + height, 0);
        heights[heights.length - 1] += Math.max(0, poolSize.height - totalHeight);
        let y = 0;
        lanes.forEach((lane, index) => {
            const height = heights[index];
            lane.position = { x: bandWidth, y };
            lane.size = { width, height };
            y += height;
        });
        pool.size = { width: bandWidth + width, height: y };
    }

    layoutBpmnLanes(): void {
        for (const instance of this.getAllInstances()) {
            if (instance.eClassName === 'Participant' && this.getStackedBpmnPool(instance)) {
                this.layoutStackedPool(instance, this.getStackedLanes(instance));
            }
        }
    }

    getStackedLaneOrder(instance: EcoreInstance): { index: number; count: number } | undefined {
        if (instance.eClassName !== 'Lane') return undefined;
        const pool = this.getStackedBpmnPool(instance);
        if (!pool) return undefined;
        const lanes = this.getStackedLanes(pool);
        const index = lanes.findIndex(lane => lane.id === instance.id);
        return index >= 0 ? { index, count: lanes.length } : undefined;
    }

    moveStackedLane(id: string, direction: 'up' | 'down'): boolean {
        const lane = this.getInstance(id);
        if (!lane || lane.eClassName !== 'Lane') return false;
        const pool = this.getStackedBpmnPool(lane);
        if (!pool) return false;
        const lanes = this.getStackedLanes(pool);
        const index = lanes.findIndex(candidate => candidate.id === id);
        const destination = index + (direction === 'up' ? -1 : 1);
        if (index < 0 || !lanes[destination]) return false;
        [lanes[index], lanes[destination]] = [lanes[destination], lanes[index]];
        this.layoutStackedPool(pool, lanes);
        return true;
    }

    applyStackedBpmnBounds(
        instance: EcoreInstance,
        position?: { x: number; y: number },
        size?: { width: number; height: number }
    ): boolean {
        const pool = this.getStackedBpmnPool(instance);
        if (!pool) return false;
        const lanes = this.getStackedLanes(pool);
        if (!lanes.length) return false;
        const poolSize = pool.size ?? this.getMappedSize(pool);
        if (pool === instance) {
            if (position) pool.position = position;
            if (size) {
                pool.size = { ...size };
                let reduction = poolSize.height - size.height;
                for (const lane of [...lanes].reverse()) {
                    if (reduction <= 0 || !lane.size) break;
                    const amount = Math.min(reduction, Math.max(0, lane.size.height - this.getLaneMinimumSize(lane).height));
                    lane.size = { ...lane.size, height: lane.size.height - amount };
                    reduction -= amount;
                }
            }
        } else if (size && instance.size) {
            const index = lanes.findIndex(lane => lane.id === instance.id);
            if (index < 0) return false;
            const next = lanes[index + 1];
            const oldHeight = instance.size.height;
            const minimumDelta = this.getLaneMinimumSize(instance).height - oldHeight;
            const maximumDelta = next?.size ? next.size.height - this.getLaneMinimumSize(next).height : Infinity;
            const delta = Math.max(minimumDelta, Math.min(maximumDelta, size.height - oldHeight));
            instance.size = { ...instance.size, height: oldHeight + delta };
            if (next?.size) next.size = { ...next.size, height: next.size.height - delta };
            else pool.size = { ...poolSize, height: poolSize.height + delta };
        }
        this.layoutStackedPool(pool, lanes);
        return true;
    }

    private prepareDefaultContainer(
        path: CreationContainerPath,
        finalReference: string,
        targetClass: string,
        model: InstanceModel,
        created: string[],
        selectedContainer?: EcoreInstance
    ): EcoreInstance {
        if (typeof path.rootClass !== 'string' || !Array.isArray(path.steps) || path.steps.some(step =>
            !step || typeof step.referenceName !== 'string' || typeof step.className !== 'string')) {
            throw new Error('Invalid default container path.');
        }

        const classNames = [path.rootClass, ...path.steps.map(step => step.className)];
        if (selectedContainer && selectedContainer.eClassName !== path.rootClass) {
            throw new Error('The containment path must start at the selected container.');
        }
        if (new Set(classNames).size !== classNames.length) {
            throw new Error('A default container path cannot repeat a class.');
        }
        const classes = classNames.map(className => {
            const cls = this.metamodelRegistry.findEClass(className);
            if (!cls || (cls.get?.('abstract') ?? cls.abstract) || (cls.get?.('interface') ?? cls.interface)) {
                throw new Error(`Cannot create default container '${className}'.`);
            }
            return cls;
        });
        const links = [...path.steps, { referenceName: finalReference, className: targetClass }];
        links.forEach(({ referenceName, className }, index) => {
            const ref = this.collectAllStructuralFeatures(classes[index]).filter(isEReference).reverse()
                .find(feature => (feature.get?.('name') ?? feature.name) === referenceName);
            const type = ref?.get?.('eType') ?? ref?.eType;
            const typeName = type?.get?.('name') ?? type?.name;
            if (!(ref?.get?.('containment') ?? ref?.containment) ||
                (ref?.get?.('upperBound') ?? ref?.upperBound) === 0 ||
                !typeName || !this.isSubtypeOf(className, typeName)) {
                throw new Error(`'${classNames[index]}.${referenceName}' cannot contain '${className}'.`);
            }
        });

        const makeContainer = (index: number, isRoot: boolean): EcoreInstance => {
            const container = this.instanceFactory.createInstance(classNames[index], model.metamodelKey, { x: 0, y: 0 }, { hidden: true, isRoot });
            this.initializeAttributes(container, classes[index]);
            model.instances.set(container.id, container);
            created.push(container.id);
            if (isRoot) model.rootInstances.add(container.id);
            return container;
        };
        let container = selectedContainer ?? [...model.rootInstances].map(id => model.instances.get(id))
            .find(instance => instance?.hidden && instance.eClassName === path.rootClass) ?? makeContainer(0, true);

        path.steps.forEach((step, index) => {
            const value = container.references.get(step.referenceName);
            const ids = Array.isArray(value) ? value : value ? [value] : [];
            let child = ids.map(id => model.instances.get(id))
                .find(instance => instance?.hidden && instance.eClassName === step.className);
            if (!child) {
                child = makeContainer(index + 1, false);
                this.createReference(container.id, step.referenceName, child.id);
            }
            container = child;
        });
        return container;
    }

    planBoundLineGrowth(
        instanceId: string, position: Point, size: Dimension, plannedSizes: ReadonlyMap<string, Dimension>
    ): Map<string, Dimension> | undefined {
        const instance = this.getInstance(instanceId);
        const container = instance && this.getDiagramParent(instanceId);
        if (!instance || !container || this.getStackedBpmnPool(container)) return undefined;
        const binding = this.getPlacementBinding(container, instance.eClassName);
        if (binding?.config.type !== 'composite') return undefined;

        const initialSize = plannedSizes.get(container.id) ?? container.size ?? this.getMappedSize(container);
        const { growth } = this.projectToPlacementTarget(position, size, container, binding, { x: 0, y: 0 }, initialSize, true);
        if (!growth) return undefined;

        const sizes = new Map(plannedSizes);
        const { axis, amount } = growth;
        const coordinate = axis === 'width' ? 'x' : 'y';
        sizes.set(container.id, { ...initialSize, [axis]: initialSize[axis] + amount });
        const grown: EcoreInstance[] = [container];
        const visited = new Set([container.id]);
        let current = container;
        let ancestor = this.getDiagramParent(current.id);
        while (ancestor && !visited.has(ancestor.id) && this.childContributesToContainerSize(ancestor, current)) {
            visited.add(ancestor.id);
            const needed = (current.position?.[coordinate] ?? 0) + sizes.get(current.id)![axis];
            const existing = sizes.get(ancestor.id) ?? ancestor.size ?? this.getMappedSize(ancestor);
            if (needed <= existing[axis] || this.getStackedBpmnPool(ancestor)) break;
            sizes.set(ancestor.id, { ...existing, [axis]: needed });
            grown.push(ancestor);
            current = ancestor;
            ancestor = this.getDiagramParent(current.id);
        }

        // Keep the head of the line in place and respect any enclosing shape's placement rules.
        for (const element of grown) {
            const original = element.position ?? { x: 0, y: 0 };
            const requested = sizes.get(element.id)!;
            const allowed = this.constrainInstanceBounds(element.id, original, requested, sizes);
            if (!allowed.size || !allowed.position ||
                Math.abs(allowed.size.width - requested.width) > 1e-6 || Math.abs(allowed.size.height - requested.height) > 1e-6 ||
                this.distanceSquared(original, allowed.position) > 1e-12) return undefined;
        }
        return sizes;
    }

    constrainInstanceBounds(
        instanceId: string,
        proposedPosition?: { x: number; y: number },
        proposedSize?: { width: number; height: number },
        plannedSizes?: ReadonlyMap<string, Dimension>
    ): { position?: { x: number; y: number }; size?: { width: number; height: number } } {
        const instance = this.getInstance(instanceId);
        if (!instance) return { position: proposedPosition, size: proposedSize };

        const defaultSize = this.getMappedSize(instance);
        const size = {
            width: Math.max(1, proposedSize?.width ?? instance.size?.width ?? defaultSize.width),
            height: Math.max(1, proposedSize?.height ?? instance.size?.height ?? defaultSize.height)
        };
        let position = proposedPosition
            ? { ...proposedPosition }
            : instance.position
                ? { ...instance.position }
                : { x: 0, y: 0 };

        const container = this.getDiagramParent(instanceId);
        const containerBinding = container && this.getPlacementBinding(container, instance.eClassName);
        const placement = this.getSingleRequiredPlacement(instance);
        if (placement && placement.target.id !== container?.id && !containerBinding?.rule) {
            position = this.projectToPlacementTarget(position, size, placement.target,
                this.getPlacementBinding(placement.target, instance.eClassName), undefined, plannedSizes?.get(placement.target.id)).position;
        }

        if (container && !(instance.eClassName === 'Lane' && this.getStackedBpmnPool(instance))) {
            const plannedSize = plannedSizes?.get(container.id);
            if (containerBinding?.rule?.mode !== 'none') {
                const containerSize = this.getMappedSize(container);
                const width = plannedSize?.width ?? container.size?.width ?? containerSize.width;
                const height = plannedSize?.height ?? container.size?.height ?? containerSize.height;
                size.width = Math.min(size.width, width);
                size.height = Math.min(size.height, height);
            }
            // Child coordinates are local to their visible container.
            position = this.projectToPlacementTarget(position, size, container, containerBinding, { x: 0, y: 0 }, plannedSize).position;
        }

        const children = this.getDiagramChildren(instanceId);
        for (const child of children) {
            if (!this.childContributesToContainerSize(instance, child)) continue;
            const childSize = this.getMappedSize(child);
            const width = child.size?.width ?? childSize.width;
            const height = child.size?.height ?? childSize.height;
            size.width = Math.max(size.width, (child.position?.x ?? 0) + width);
            size.height = Math.max(size.height, (child.position?.y ?? 0) + height);
        }

        return { position, size };
    }

    /** Reuse containment lookups while building the graph. The build only changes positions and sizes. */
    withDiagramTopology(build: () => void): void {
        const instances = this.getActiveInstanceModel()?.instances;
        if (!instances || this.diagramTopology) {
            build();
            return;
        }

        const containers = new Map<string, EcoreInstance>();
        const contained = new Map<string, EcoreInstance[]>();
        const classReferences = new Map<string, string[]>();
        for (const instance of instances.values()) {
            let names = classReferences.get(instance.eClassName);
            if (!names) {
                names = this.getContainmentReferenceNames(instance.eClassName);
                classReferences.set(instance.eClassName, names);
            }
            const children: EcoreInstance[] = [];
            for (const id of this.getContainedIds(instance, names)) {
                if (!containers.has(id)) containers.set(id, instance);
                const child = instances.get(id);
                if (child) children.push(child);
            }
            contained.set(instance.id, children);
        }
        this.diagramTopology = {
            bpmn: this.usesBpmnMetamodel(), containers, contained, diagramParents: new Map(), diagramChildren: new Map()
        };
        try {
            build();
        } finally {
            this.diagramTopology = undefined;
        }
    }

    getContainingInstance(childInstanceId: string): EcoreInstance | undefined {
        if (this.diagramTopology) return this.diagramTopology.containers.get(childInstanceId);
        for (const candidate of this.getAllInstances()) {
            for (const name of this.getContainmentReferenceNames(candidate.eClassName)) {
                const value = candidate.references.get(name);
                if (value === childInstanceId || (Array.isArray(value) && value.includes(childInstanceId))) {
                    return candidate;
                }
            }
        }
        return undefined;
    }

    getDiagramParent(instanceId: string): EcoreInstance | undefined {
        const parents = this.diagramTopology?.diagramParents;
        if (parents?.has(instanceId)) return parents.get(instanceId);
        const parent = this.findDiagramParent(instanceId);
        parents?.set(instanceId, parent);
        return parent;
    }

    private findDiagramParent(instanceId: string): EcoreInstance | undefined {
        const instance = this.getInstance(instanceId);
        if (instance && this.usesBpmnMetamodel()) {
            if (instance.eClassName === 'Lane') {
                return this.getBpmnPoolForLane(instance);
            }
            if (this.isSubtypeOf(instance.eClassName, 'FlowNode')) {
                const process = this.getContainingInstance(instanceId);
                const lane = process && this.getAllInstances().find(candidate => candidate.eClassName === 'Lane' &&
                    this.getReferenceTargets(candidate, 'flowNodeRefs').some(node => node.id === instanceId) &&
                    this.getBpmnLaneProcess(candidate)?.id === process.id);
                if (lane) return lane.hidden ? this.getBpmnPoolForLane(lane) : lane;
            }
        }
        const visited = new Set([instanceId]);
        let parent = this.getContainingInstance(instanceId);
        while (parent?.hidden && !visited.has(parent.id)) {
            visited.add(parent.id);
            parent = this.getContainingInstance(parent.id);
        }
        return parent && !visited.has(parent.id) ? parent : undefined;
    }

    getDiagramChildren(containerId: string): EcoreInstance[] {
        const cache = this.diagramTopology?.diagramChildren;
        const cached = cache?.get(containerId);
        if (cached) return cached;
        const container = this.getInstance(containerId);
        if (!container) return [];
        const projected = this.usesBpmnMetamodel() ? this.getBpmnDiagramChildren(container) : [];
        const visited = new Set([containerId]);
        const visible: EcoreInstance[] = [];
        const visit = (parent: EcoreInstance): void => {
            for (const child of this.getContainedInstances(parent.id)) {
                if (visited.has(child.id)) continue;
                visited.add(child.id);
                if (child.hidden) visit(child);
                else visible.push(child);
            }
        };
        visit(container);
        const children = [...new Map([...visible, ...projected]
            .filter(child => this.getDiagramParent(child.id)?.id === containerId)
            .map(child => [child.id, child] as const)).values()];
        cache?.set(containerId, children);
        return children;
    }

    private expandDiagramContainersFor(instance: EcoreInstance): void {
        const visited = new Set([instance.id]);
        let child = instance;
        let parent = this.getDiagramParent(child.id);
        while (parent && !visited.has(parent.id)) {
            if (!this.childContributesToContainerSize(parent, child)) break;
            visited.add(parent.id);
            const childSize = child.size ?? this.getMappedSize(child);
            const parentSize = parent.size ?? this.getMappedSize(parent);
            parent.size = {
                width: Math.max(parentSize.width, (child.position?.x ?? 0) + childSize.width),
                height: Math.max(parentSize.height, (child.position?.y ?? 0) + childSize.height)
            };
            child = parent;
            parent = this.getDiagramParent(child.id);
        }
    }

    hasBpmnChildren(instanceId: string): boolean {
        const instance = this.getInstance(instanceId);
        if (!instance || !this.usesBpmnMetamodel()) return false;
        return this.getBpmnDiagramChildren(instance).length > 0;
    }

    private getContainedInstances(containerInstanceId: string): EcoreInstance[] {
        if (this.diagramTopology) return this.diagramTopology.contained.get(containerInstanceId) ?? [];
        const container = this.getInstance(containerInstanceId);
        if (!container) return [];
        return [...this.getContainedIds(container, this.getContainmentReferenceNames(container.eClassName))]
            .map(id => this.getInstance(id)).filter((child): child is EcoreInstance => !!child);
    }

    private getContainmentReferenceNames(className: string): string[] {
        return this.collectAllStructuralFeatures(this.metamodelRegistry.findEClass(className)).filter(isEReference)
            .filter(ref => ref.containment ?? ref.get?.('containment'))
            .map(ref => ref.name || ref.get?.('name'));
    }

    private getContainedIds(container: EcoreInstance, referenceNames: string[]): Set<string> {
        const ids = new Set<string>();
        for (const name of referenceNames) {
            const value = container.references.get(name);
            if (typeof value === 'string') ids.add(value);
            else if (Array.isArray(value)) value.forEach(id => ids.add(id));
        }
        return ids;
    }

    getInstanceShapeMapping(instance: EcoreInstance): ShapeMapping | undefined {
        const base = this.shapeMappingStorage.getMapping(instance.eClassName);
        if (!instance.attributes?.size) return base;

        const eClass = this.metamodelRegistry.findEClass(instance.eClassName);
        const features = eClass?.get ? eClass.get('eStructuralFeatures') : eClass?.eStructuralFeatures;
        const attributes = features?.filter(isEAttribute) ?? [];
        for (const feature of attributes) {
            if (!isEEnum(feature.eType ?? feature.get?.('eType'))) continue;
            const name = feature.name ?? feature.get?.('name');
            const value = instance.attributes.get(name);
            if (name && value !== undefined && value !== null) {
                const mapping = this.shapeMappingStorage.getMapping(instance.eClassName, name, String(value));
                if (mapping) return mapping;
            }
        }
        return base;
    }

    private getMappedSize(instance: EcoreInstance): { width: number; height: number } {
        const config = this.getInstanceShapeMapping(instance)?.shapeConfig;
        return {
            width: Math.max(1, config?.width ?? 120),
            height: Math.max(1, config?.height ?? 60)
        };
    }

    private getSingleRequiredPlacement(instance: EcoreInstance): { target: EcoreInstance } | undefined {
        const eClass = this.metamodelRegistry.findEClass(instance.eClassName);
        if (!eClass) return undefined;
        const refs = this.collectAllStructuralFeatures(eClass).filter(isEReference).filter((ref: any) => {
            const containment = ref.containment ?? ref.get?.('containment') ?? false;
            const lower = ref.lowerBound ?? ref.get?.('lowerBound') ?? 0;
            const upper = ref.upperBound ?? ref.get?.('upperBound') ?? 1;
            return !containment && lower > 0 && upper === 1;
        });
        if (refs.length !== 1) return undefined;
        const name = refs[0].name || refs[0].get?.('name');
        const targetId = instance.references.get(name);
        if (typeof targetId !== 'string') return undefined;
        const target = this.getInstance(targetId);
        return target ? { target } : undefined;
    }

    private getPlacementBinding(target: EcoreInstance, childClass: string): PlacementBinding | undefined {
        const mapping = this.getInstanceShapeMapping(target);
        if (!mapping) return undefined;
        return {
            config: mapping.shapeConfig,
            rule: this.shapeMappingStorage.getChildBindings(mapping)?.find(rule => rule.childClass === childClass)
        };
    }

    private childContributesToContainerSize(parent: EcoreInstance, child: EcoreInstance): boolean {
        const mode = this.getPlacementBinding(parent, child.eClassName)?.rule?.mode;
        // Edge-bound children can straddle the border of the shape they track.
        return mode === undefined || mode === 'inside';
    }

    private projectToPlacementTarget(
        position: { x: number; y: number },
        size: { width: number; height: number },
        target: EcoreInstance,
        binding: PlacementBinding | undefined,
        targetOrigin: Point = target.position ?? { x: 0, y: 0 },
        plannedSize?: Dimension,
        allowLineGrowth = false
    ): PlacementResult {
        const mapping = binding?.config;
        const rule = binding?.rule;
        if (rule?.mode === 'none') return { position };
        const targetDefaultSize = this.getMappedSize(target);
        const targetWidth = plannedSize?.width ?? target.size?.width ?? targetDefaultSize.width;
        const targetHeight = plannedSize?.height ?? target.size?.height ?? targetDefaultSize.height;
        const targets: ShapeComponent[] = [];

        if (mapping?.type === 'composite') {
            const targetSize = { width: targetWidth, height: targetHeight };
            const stackedSize = this.getStackedBpmnPool(target) ? targetSize : undefined;
            resolveShapeComponents(mapping, target.componentBounds, stackedSize)?.forEach((component, index) => {
                if (!rule || appliesToComponent(rule, component, index)) {
                    targets.push(growShapeComponent(component, mapping, targetSize));
                }
            });
        } else if (mapping) {
            if (!rule || (rule.componentId === undefined && rule.componentIndex === undefined)) {
                targets.push({ ...mapping, x: 0, y: 0, width: targetWidth, height: targetHeight, rotation: 0 });
            }
        } else {
            // Unmapped containers retain the historical rectangular containment behavior.
            targets.push({
                type: 'rectangle', x: 0, y: 0, width: targetWidth, height: targetHeight,
                childBinding: 'inside', color: '', fillColor: '', lineThickness: 1, lineStyle: 'solid'
            });
        }

        const candidates: PlacementResult[] = [];
        for (const bindingTarget of targets) {
            const mode = this.getEffectiveChildBinding(bindingTarget, mapping?.type === 'composite', rule?.mode);
            if (mode === 'inside' || mode === 'both') {
                candidates.push({ position: this.constrainInsideShape(position, size, bindingTarget, targetOrigin) });
            }
            if (mode === 'on' || mode === 'both') {
                const snapped = this.constrainOnShape(position, size, bindingTarget, targetOrigin);
                const growth = allowLineGrowth && this.getLineExtension(bindingTarget, position, size, targetOrigin);
                if (growth) {
                    const coordinate = growth.axis === 'width' ? 'x' : 'y';
                    snapped[coordinate] = position[coordinate];
                    candidates.push({ position: snapped, growth });
                } else {
                    candidates.push({ position: snapped });
                }
            }
        }

        return candidates.reduce((closest, candidate) =>
            this.distanceSquared(candidate.position, position) < this.distanceSquared(closest.position, position) ? candidate : closest,
            candidates[0] ?? { position }
        );
    }

    private getLineExtension(shape: ShapeComponent, position: Point, size: Dimension, origin: Point): PlacementResult['growth'] {
        const rotation = shape.rotation ?? 0;
        const turns = Math.round(rotation / 90);
        if (shape.type !== 'line' || Math.abs(rotation - turns * 90) > 1e-6) return undefined;
        const vertical = Math.abs(turns) % 2 === 1;
        if (vertical ? !shape.growHeightWithComposite : !shape.growWidthWithComposite) return undefined;
        const center = this.shapeCenter(shape, origin);
        const halfLength = this.getVisibleLineHalfLength(shape);
        const offset = vertical ? position.y + size.height / 2 - center.y : position.x + size.width / 2 - center.x;
        return offset > halfLength + 1e-6 ? { axis: vertical ? 'height' : 'width', amount: offset - halfLength } : undefined;
    }

    private getVisibleLineHalfLength(shape: ShapeConfig): number {
        // Match the visible line inset used by the instance view.
        return Math.max(0, shape.width / 2 - Math.max(shape.lineThickness ?? 2, 4));
    }

    private getEffectiveChildBinding(
        config: Pick<ShapeConfig, 'type' | 'childBinding'>, isSubcomponent: boolean, override?: ChildBindingMode
    ): ChildBindingMode {
        const mode = override ?? config.childBinding;
        if (config.type === 'line') {
            return mode === 'none' ? 'none' : 'on';
        }
        return mode ?? (isSubcomponent ? 'none' : 'inside');
    }

    private constrainInsideShape(
        position: { x: number; y: number },
        size: { width: number; height: number },
        shape: ShapeConfig & { x: number; y: number; rotation?: number },
        origin: { x: number; y: number }
    ): { x: number; y: number } {
        const center = this.shapeCenter(shape, origin);
        const proposedCenter = { x: position.x + size.width / 2, y: position.y + size.height / 2 };
        const local = this.rotatePoint(proposedCenter, center, -(shape.rotation ?? 0));

        if (shape.type === 'circle') {
            const radius = Math.max(0.5, Math.min(shape.width, shape.height) / 2 - (Math.min(shape.width, shape.height) < 30 ? 0 : 10));
            const allowedRadius = Math.max(0, radius - Math.max(size.width, size.height) / 2);
            const dx = local.x - center.x;
            const dy = local.y - center.y;
            const length = Math.hypot(dx, dy);
            const bounded = length > allowedRadius && length > 0
                ? { x: center.x + dx / length * allowedRadius, y: center.y + dy / length * allowedRadius }
                : local;
            const world = this.rotatePoint(bounded, center, shape.rotation ?? 0);
            return { x: world.x - size.width / 2, y: world.y - size.height / 2 };
        }

        const halfWidth = Math.max(0, shape.width / 2 - size.width / 2);
        const halfHeight = Math.max(0, shape.height / 2 - size.height / 2);
        const bounded = {
            x: Math.min(Math.max(local.x, center.x - halfWidth), center.x + halfWidth),
            y: Math.min(Math.max(local.y, center.y - halfHeight), center.y + halfHeight)
        };
        const world = this.rotatePoint(bounded, center, shape.rotation ?? 0);
        return { x: world.x - size.width / 2, y: world.y - size.height / 2 };
    }

    private constrainOnShape(
        position: { x: number; y: number },
        size: { width: number; height: number },
        shape: ShapeConfig & { x: number; y: number; rotation?: number },
        origin: { x: number; y: number }
    ): { x: number; y: number } {
        const center = this.shapeCenter(shape, origin);
        const proposedCenter = { x: position.x + size.width / 2, y: position.y + size.height / 2 };
        const local = this.rotatePoint(proposedCenter, center, -(shape.rotation ?? 0));
        let edgePoint: { x: number; y: number };

        if (shape.type === 'line') {
            const halfLength = this.getVisibleLineHalfLength(shape);
            edgePoint = {
                x: Math.min(Math.max(local.x, center.x - halfLength), center.x + halfLength),
                y: center.y
            };
        } else if (shape.type === 'circle') {
            const radius = Math.max(0.5, Math.min(shape.width, shape.height) / 2 - (Math.min(shape.width, shape.height) < 30 ? 0 : 10));
            const dx = local.x - center.x;
            const dy = local.y - center.y;
            const length = Math.hypot(dx, dy);
            edgePoint = length > 0
                ? { x: center.x + dx / length * radius, y: center.y + dy / length * radius }
                : { x: center.x + radius, y: center.y };
        } else {
            const halfWidth = shape.width / 2;
            const halfHeight = shape.height / 2;
            const boundedX = Math.min(Math.max(local.x, center.x - halfWidth), center.x + halfWidth);
            const boundedY = Math.min(Math.max(local.y, center.y - halfHeight), center.y + halfHeight);
            const edges = [
                { x: center.x - halfWidth, y: boundedY },
                { x: center.x + halfWidth, y: boundedY },
                { x: boundedX, y: center.y - halfHeight },
                { x: boundedX, y: center.y + halfHeight }
            ];
            edgePoint = edges.reduce((closest, candidate) =>
                this.distanceSquared(candidate, local) < this.distanceSquared(closest, local) ? candidate : closest
            );
        }

        const world = this.rotatePoint(edgePoint, center, shape.rotation ?? 0);
        return { x: world.x - size.width / 2, y: world.y - size.height / 2 };
    }

    private shapeCenter(
        shape: { x: number; y: number; width: number; height: number },
        origin: { x: number; y: number }
    ): { x: number; y: number } {
        return { x: origin.x + shape.x + shape.width / 2, y: origin.y + shape.y + shape.height / 2 };
    }

    private rotatePoint(point: { x: number; y: number }, center: { x: number; y: number }, degrees: number): { x: number; y: number } {
        if (degrees === 0) return point;
        const radians = degrees * Math.PI / 180;
        const cos = Math.cos(radians);
        const sin = Math.sin(radians);
        const dx = point.x - center.x;
        const dy = point.y - center.y;
        return { x: center.x + dx * cos - dy * sin, y: center.y + dx * sin + dy * cos };
    }

    private distanceSquared(a: { x: number; y: number }, b: { x: number; y: number }): number {
        return (a.x - b.x) ** 2 + (a.y - b.y) ** 2;
    }

    private boundToString(ub: number | undefined): string {
        if (ub === undefined) return '1';
        return ub === -1 ? '*' : String(ub);
    }

    private findDefaultContainer(
        requirements: Array<{ containerClassName: string; referenceName: string; lowerBound: number; upperBound: number }>,
        instanceModel: InstanceModel
    ): { instance: EcoreInstance; referenceName: string } | undefined {
        for (const requirement of requirements) {
            const existing = this.findInstanceByClass(requirement.containerClassName, instanceModel);
            if (existing) {
                return { instance: existing, referenceName: requirement.referenceName };
            }

            const rootInstance = this.findRootInstance(requirement.containerClassName, instanceModel);
            if (rootInstance) {
                return { instance: rootInstance, referenceName: requirement.referenceName };
            }
        }
        return undefined;
    }

    private findIncomingContainmentRequirements(targetClassName: string): Array<{
        containerClassName: string;
        referenceName: string;
        lowerBound: number;
        upperBound: number;
    }> {
        const activeMetamodel = this.metamodelRegistry.getActiveMetamodel();
        const results: Array<{ containerClassName: string; referenceName: string; lowerBound: number; upperBound: number }> = [];
        if (!activeMetamodel) return results;

        for (const pkg of activeMetamodel.ePackages ?? []) {
            const classifiers = (pkg as any).eClassifiers ?? (pkg as any).get?.('eClassifiers');
            let classifierArray: any[] = [];
            if (Array.isArray(classifiers)) classifierArray = classifiers;
            else if (classifiers?.forEach) classifiers.forEach((c: any) => classifierArray.push(c));

            for (const cls of classifierArray) {
                if (!cls) continue;
                const isClass = typeof (cls as any).get === 'function'
                    ? (cls as any).eClass?.values?.name === 'EClass' || true
                    : true;
                if (!isClass) continue;

                const className = (cls as any).name || (cls as any).get?.('name');
                const features = (cls as any).eStructuralFeatures || (cls as any).get?.('eStructuralFeatures') || [];
                let featureArray: any[] = [];
                if (Array.isArray(features)) featureArray = features;
                else if (features?.forEach) features.forEach((f: any) => featureArray.push(f));

                for (const ref of featureArray.filter(isEReference)) {
                    const containment = ref.containment ?? ref.get?.('containment');
                    const eType = ref.eType || ref.get?.('eType');
                    const typeName = eType?.name || eType?.get?.('name');
                    const matchesType =
                        containment &&
                        typeName &&
                        (typeName === targetClassName || this.isSubtypeOf(targetClassName, typeName));
                    if (matchesType) {
                        results.push({
                            containerClassName: className,
                            referenceName: ref.name || ref.get?.('name'),
                            lowerBound: ref.lowerBound ?? ref.get?.('lowerBound') ?? 0,
                            upperBound: ref.upperBound ?? ref.get?.('upperBound') ?? -1
                        });
                    }
                }
            }
        }
        return results;
    }

    private countRefValue(value: string | string[] | undefined): number {
        if (!value) return 0;
        if (Array.isArray(value)) return value.length;
        return value ? 1 : 0;
    }

    private initializeAttributes(instance: EcoreInstance, eClass: any): void {
        let structuralFeatures: any[] = [];
        
        if (eClass.eStructuralFeatures) {
            if (Array.isArray(eClass.eStructuralFeatures)) {
                structuralFeatures = eClass.eStructuralFeatures;
            } else if (typeof eClass.eStructuralFeatures.forEach === 'function') {
                eClass.eStructuralFeatures.forEach((feature: any) => {
                    if (feature) structuralFeatures.push(feature);
                });
            } else if (eClass.eStructuralFeatures.size && typeof eClass.eStructuralFeatures.size === 'function') {
                for (let i = 0; i < eClass.eStructuralFeatures.size(); i++) {
                    const feature = eClass.eStructuralFeatures.get(i);
                    if (feature) structuralFeatures.push(feature);
                }
            }
        }


        const attributes = structuralFeatures.filter(isEAttribute);
        for (const attr of attributes) {
            let defaultValue: any = null;

            const eType = attr.eType || attr.get?.('eType');
            const typeName = eType?.name || eType?.get?.('name') || 'EString';
            const lowerTypeName = typeName.toLowerCase();
            
            if (lowerTypeName.includes('string')) {
                defaultValue = '';
            } else if (lowerTypeName.includes('int') || lowerTypeName.includes('long')) {
                defaultValue = 0;
            } else if (lowerTypeName.includes('boolean')) {
                defaultValue = false;
            } else if (lowerTypeName.includes('double') || lowerTypeName.includes('float')) {
                defaultValue = 0.0;
            }

            const attrName = attr.name || attr.get?.('name');
            if (attrName) {
                instance.attributes.set(attrName, defaultValue);
                console.log(`Set default value for attribute ${attrName}: ${defaultValue}`);
            }
        }

        const references = structuralFeatures.filter(isEReference);
        for (const ref of references) {
            const refName = ref.name || ref.get?.('name');
            const upperBound = ref.upperBound || ref.get?.('upperBound') || 1;
            
            if (refName) {
                if (upperBound === 1) {
                    instance.references.set(refName, '');
                } else {
                    instance.references.set(refName, []);
                }
                console.log(`Initialized reference ${refName} with upperBound ${upperBound}`);
            }
        }
    }

    getInstance(instanceId: string): EcoreInstance | undefined {
        const instanceModel = this.getActiveInstanceModel();
        if (!instanceModel) {
            return undefined;
        }
        return instanceModel.instances.get(instanceId);
    }

    private findInstanceByClass(className: string, instanceModel: InstanceModel): EcoreInstance | undefined {
        for (const instance of instanceModel.instances.values()) {
            if (instance.eClassName === className && !instance.hidden) {
                return instance;
            }
        }
        return undefined;
    }

    private findRootInstance(className: string, instanceModel: InstanceModel): EcoreInstance | undefined {
        for (const instance of instanceModel.instances.values()) {
            if (instance.eClassName === className && instance.isRoot) {
                return instance;
            }
        }
        return undefined;
    }

    private collectAllStructuralFeatures(eClass: any, visited: Set<string> = new Set()): any[] {
        if (!eClass) {
            return [];
        }

        const className = eClass.get ? eClass.get('name') : eClass.name;
        if (!className || visited.has(className)) {
            return [];
        }
        visited.add(className);

        const allFeatures: any[] = [];

        const eSuperTypes = eClass.get ? eClass.get('eSuperTypes') : eClass.eSuperTypes;
        if (eSuperTypes) {
            let superTypes: any[] = [];
            if (Array.isArray(eSuperTypes)) {
                superTypes = eSuperTypes;
            } else if (eSuperTypes.forEach) {
                eSuperTypes.forEach((st: any) => superTypes.push(st));
            }

            for (const superType of superTypes) {
                const superTypeName = superType.get ? superType.get('name') : superType.name;
                if (superTypeName) {
                    const superEClass = this.metamodelRegistry.findEClass(superTypeName);
                    if (superEClass) {
                        const inheritedFeatures = this.collectAllStructuralFeatures(superEClass, visited);
                        allFeatures.push(...inheritedFeatures);
                    }
                }
            }
        }

        let structuralFeatures: any[] = [];
        if (eClass.eStructuralFeatures) {
            if (Array.isArray(eClass.eStructuralFeatures)) {
                structuralFeatures = eClass.eStructuralFeatures;
            } else if (typeof eClass.eStructuralFeatures.forEach === 'function') {
                eClass.eStructuralFeatures.forEach((feature: any) => {
                    structuralFeatures.push(feature);
                });
            } else if (eClass.eStructuralFeatures.size && typeof eClass.eStructuralFeatures.size === 'function') {
                for (let i = 0; i < eClass.eStructuralFeatures.size(); i++) {
                    const feature = eClass.eStructuralFeatures.get(i);
                    if (feature) structuralFeatures.push(feature);
                }
            }
        } else if (eClass.get && typeof eClass.get === 'function') {
            const features = eClass.get('eStructuralFeatures');
            if (features) {
                if (Array.isArray(features)) {
                    structuralFeatures = features;
                } else if (typeof features.forEach === 'function') {
                    features.forEach((feature: any) => {
                        structuralFeatures.push(feature);
                    });
                }
            }
        }

        allFeatures.push(...structuralFeatures);
        return allFeatures;
    }

    setAttributeValue(instanceId: string, attributeName: string, value: any): void {
        const instance = this.getInstance(instanceId);
        if (!instance) {
            throw new Error(`Instance '${instanceId}' not found`);
        }

        const eClass = this.metamodelRegistry.findEClass(instance.eClassName);
        if (!eClass) {
            throw new Error(`EClass '${instance.eClassName}' not found in metamodel`);
        }

        const allStructuralFeatures = this.collectAllStructuralFeatures(eClass);

        const attributes = allStructuralFeatures.filter(isEAttribute);
        const attr = attributes.find((a: any) => {
            const attrName = a.name || a.get?.('name');
            return attrName === attributeName;
        });
        if (!attr) {
            throw new Error(`Attribute '${attributeName}' not found in class '${instance.eClassName}' (including inherited attributes)`);
        }

        if (value === null || value === undefined) {
            instance.attributes.delete(attributeName);
            console.log(`Cleared attribute ${attributeName} on instance ${instanceId} to use base mapping`);
        } else {
            instance.attributes.set(attributeName, value);
            console.log(`Set attribute ${attributeName} = ${value} on instance ${instanceId}`);
        }
        
        const verifyValue = instance.attributes.get(attributeName);
        console.log(`[InstanceStorage] Verified attribute ${attributeName} on instance ${instanceId}:`, verifyValue);
        console.log(`[InstanceStorage] All attributes for instance ${instanceId}:`, Array.from(instance.attributes.entries()));
    }

    createReference(sourceInstanceId: string, referenceName: string, targetInstanceId: string): void {
        const sourceInstance = this.getInstance(sourceInstanceId);
        if (!sourceInstance) {
            throw new Error(`Source instance '${sourceInstanceId}' not found`);
        }

        const targetInstance = this.getInstance(targetInstanceId);
        if (!targetInstance) {
            throw new Error(`Target instance '${targetInstanceId}' not found`);
        }

        const eClass = this.metamodelRegistry.findEClass(sourceInstance.eClassName);
        if (!eClass) {
            throw new Error(`EClass '${sourceInstance.eClassName}' not found in metamodel`);
        }

        const references = this.collectAllStructuralFeatures(eClass).filter(isEReference).reverse();
        
        const ref = references.find((r: any) => {
            const name = r.get ? r.get('name') : r.name;
            return name === referenceName;
        });
        if (!ref) {
            const availableRefs = references.map(r => {
                const name = r.get ? r.get('name') : r.name;
                return name;
            });
            console.error(`Reference '${referenceName}' not found in class '${sourceInstance.eClassName}'. Available references:`, availableRefs);
            throw new Error(`Reference '${referenceName}' not found in class '${sourceInstance.eClassName}'. Available references: ${availableRefs.join(', ')}`);
        }

        const refEType = ref.get ? ref.get('eType') : ref.eType;
        const refTypeName = refEType ? (refEType.get ? refEType.get('name') : refEType.name) : null;
        if (refTypeName && refTypeName !== targetInstance.eClassName) {
            if (!this.isSubtypeOf(targetInstance.eClassName, refTypeName)) {
                throw new Error(
                    `Type mismatch: reference '${referenceName}' expects type '${refTypeName}' but got '${targetInstance.eClassName}'`
                );
            }
        }

        const lower = ref.get ? (ref.get('lowerBound') ?? 0) : (ref.lowerBound ?? 0);
        const upper = ref.get ? (ref.get('upperBound') ?? 1) : (ref.upperBound ?? 1);
        const currentValue = sourceInstance.references.get(referenceName);
        const currentCount = this.countRefValue(currentValue);

        if (upper === 1) {
            if (currentCount === 1) {
                throw new Error(`Reference '${referenceName}' on '${sourceInstance.eClassName}' already has a target (upperBound=1).`);
            }
            sourceInstance.references.set(referenceName, targetInstanceId);
        } else {
            if (upper !== -1 && currentCount >= upper) {
                throw new Error(`Reference '${referenceName}' exceeds upperBound (${upper}).`);
            }
            if (Array.isArray(currentValue)) {
                currentValue.push(targetInstanceId);
            } else {
                sourceInstance.references.set(referenceName, [targetInstanceId]);
            }
        }

        if (ref.containment) {
            const instanceModel = this.getActiveInstanceModel();
            if (instanceModel) {
                instanceModel.rootInstances.delete(targetInstanceId);
            }
        }

        const opposite = ref.eOpposite || ref.get?.('eOpposite');
        if (opposite) {
            const oppositeName = opposite.name || opposite.get?.('name');
            if (oppositeName) {
                const targetEClass = this.metamodelRegistry.findEClass(targetInstance.eClassName);
                const targetRefs = targetEClass ? this.collectAllStructuralFeatures(targetEClass).filter(isEReference).reverse() : [];
                const targetOppRef = targetRefs.find((r: any) => (r.name || r.get?.('name')) === oppositeName);
                if (targetOppRef) {
                    const tUpper = targetOppRef.upperBound ?? targetOppRef.get?.('upperBound') ?? 1;
                    const targetCurrent = targetInstance.references.get(oppositeName);
                    const targetCount = this.countRefValue(targetCurrent);
                    if (tUpper === 1 && targetCount === 1) {
                        throw new Error(`Opposite reference '${oppositeName}' on '${targetInstance.eClassName}' already has a target (upperBound=1).`);
                    }
                    if (tUpper !== -1 && targetCount >= tUpper) {
                        throw new Error(`Opposite reference '${oppositeName}' exceeds upperBound (${tUpper}).`);
                    }
                    if (tUpper === 1) {
                        targetInstance.references.set(oppositeName, sourceInstanceId);
                    } else {
                        if (Array.isArray(targetCurrent)) {
                            targetCurrent.push(sourceInstanceId);
                        } else {
                            targetInstance.references.set(oppositeName, [sourceInstanceId]);
                        }
                    }
                }
            }
        }

        if (lower === 1 && upper === 1) {
            const afterCount = this.countRefValue(sourceInstance.references.get(referenceName));
            if (afterCount !== 1) {
                throw new Error(`Reference '${referenceName}' must have exactly one target ([1..1]).`);
            }
        }
    }

    validateActiveModel(): string[] {
        const errors: string[] = [];
        const model = this.getActiveInstanceModel();
        if (!model) return errors;

        for (const inst of model.instances.values()) {
            const eClass = this.metamodelRegistry.findEClass(inst.eClassName);
            if (!eClass) continue;
            const refs = (eClass.eStructuralFeatures || []).filter(isEReference);
            for (const ref of refs) {
                const name = ref.name || ref.get?.('name');
                const lower = ref.lowerBound ?? ref.get?.('lowerBound') ?? 0;
                const upper = ref.upperBound ?? ref.get?.('upperBound') ?? 1;
                const cnt = this.countRefValue(inst.references.get(name));
                if (lower > 0 && cnt < lower) {
                    errors.push(`Instance ${inst.id} (${inst.eClassName}) violates lowerBound ${lower} on reference '${name}'.`);
                }
                if (upper !== -1 && cnt > upper) {
                    errors.push(`Instance ${inst.id} (${inst.eClassName}) exceeds upperBound ${upper} on reference '${name}'.`);
                }
            }
        }
        return errors;
    }

    deleteInstance(instanceId: string): boolean {
        const instanceModel = this.getActiveInstanceModel();
        if (!instanceModel) {
            return false;
        }

        const deleted = instanceModel.instances.delete(instanceId);
        if (deleted) {
            instanceModel.rootInstances.delete(instanceId);
            for (const instance of instanceModel.instances.values()) {
                for (const [referenceName, value] of instance.references.entries()) {
                    if (value === instanceId) {
                        instance.references.delete(referenceName);
                    } else if (Array.isArray(value)) {
                        const remaining = value.filter(targetId => targetId !== instanceId);
                        if (remaining.length === 0) {
                            instance.references.delete(referenceName);
                        } else if (remaining.length !== value.length) {
                            instance.references.set(referenceName, remaining);
                        }
                    }
                }
            }
        }

        return deleted;
    }

    getAllInstances(): EcoreInstance[] {
        const instanceModel = this.getActiveInstanceModel();
        if (!instanceModel) {
            return [];
        }
        return Array.from(instanceModel.instances.values());
    }

    getRootInstances(): EcoreInstance[] {
        const instanceModel = this.getActiveInstanceModel();
        if (!instanceModel) {
            return [];
        }

        const rootInstances: EcoreInstance[] = [];
        for (const rootId of instanceModel.rootInstances) {
            const instance = instanceModel.instances.get(rootId);
            if (instance) {
                rootInstances.push(instance);
            }
        }

        return rootInstances;
    }

    clearInstanceModel(metamodelKey: string): void {
        for (const [id, model] of this.instanceModels) {
            if (model.metamodelKey === metamodelKey) this.instanceModels.delete(id);
        }
        this.activeDiagramIds.delete(metamodelKey);
        console.log(`Cleared instance model for metamodel ${metamodelKey}`);
    }

    clearAll(): void {
        this.instanceModels.clear();
        this.activeDiagramIds.clear();
        this.instanceFactory.resetCounter();
        console.log('Cleared all instance models');
    }

    isSubtypeOf(className: string, superTypeName: string): boolean {
        if (className === superTypeName) {
            return true;
        }

        const eClass = this.metamodelRegistry.findEClass(className);
        if (!eClass) {
            return false;
        }

        const eSuperTypes = eClass.get ? eClass.get('eSuperTypes') : eClass.eSuperTypes;
        if (!eSuperTypes) {
            return false;
        }

        let superTypes: any[] = [];
        if (Array.isArray(eSuperTypes)) {
            superTypes = eSuperTypes;
        } else if (eSuperTypes.forEach) {
            eSuperTypes.forEach((st: any) => superTypes.push(st));
        }

        for (const superType of superTypes) {
            const stName = superType.get ? superType.get('name') : superType.name;
            if (stName === superTypeName) {
                return true;
            }   
            if (this.isSubtypeOf(stName, superTypeName)) {
                return true;
            }
        }

        return false;
    }

    serializeActiveInstanceModel(): string | undefined {
        const instanceModel = this.getActiveInstanceModel();
        return instanceModel && this.serializeInstanceModel(instanceModel);
    }

    serializeInstanceModel(instanceModel: InstanceModel): string {
        return JSON.stringify({
            metamodelKey: instanceModel.metamodelKey,
            diagramName: instanceModel.diagramName,
            rootInstances: [...instanceModel.rootInstances],
            ...(instanceModel.diagramTexts.length > 0 ? { diagramTexts: instanceModel.diagramTexts } : {}),
            instances: [...instanceModel.instances.values()].map(instance => ({
                ...instance,
                attributes: Object.fromEntries(instance.attributes),
                references: Object.fromEntries(instance.references)
            }))
        }, null, 2);
    }

    saveInstanceModel(filename?: string): { success: boolean; message: string; filePath?: string } {
        try {
            const content = this.serializeActiveInstanceModel();
            if (content === undefined) {
                return { success: false, message: 'No active instance model to save' };
            }
            const defaultFilename = 'instances.json';
            const finalFilename = filename || defaultFilename;
            
            const targetPath = path.isAbsolute(finalFilename)
                ? finalFilename
                : path.resolve(process.cwd(), 'samples', 'instances', finalFilename);

            fs.mkdirSync(path.dirname(targetPath), { recursive: true });
            fs.writeFileSync(targetPath, content, { encoding: 'utf8' });

            return {
                success: true,
                message: `Instance model saved successfully to ${targetPath}`,
                filePath: targetPath
            };
        } catch (error) {
            return {
                success: false,
                message: `Failed to save instance model: ${error instanceof Error ? error.message : String(error)}`
            };
        }
    }

    loadInstanceModel(content: string, filename: string): { success: boolean; message: string } {
        try {
            const model = this.prepareInstanceModel(content, undefined, filename);
            if (model.metamodelKey !== this.metamodelRegistry.getActiveMetamodelKey()) {
                throw new Error('Open the metamodel associated with this diagram first.');
            }
            this.installPreparedInstanceModel(model);
            return { success: true, message: `Instance model loaded successfully from ${filename}` };
        } catch (error) {
            return {
                success: false,
                message: `Failed to load instance model: ${error instanceof Error ? error.message : String(error)}`
            };
        }
    }

    prepareInstanceModel(
        content: string, project?: { metamodelKey: string; classes: ReadonlySet<string> }, filename?: string
    ): InstanceModel {
        const parsed = JSON.parse(content);
        if (typeof parsed?.metamodelKey !== 'string' || !parsed.metamodelKey || !Array.isArray(parsed.instances)) {
            throw new Error('Invalid instance model format: missing required fields.');
        }
        const metamodelKey: string = parsed.metamodelKey;
        if (project && metamodelKey !== project.metamodelKey) {
            throw new Error(`The diagram belongs to metamodel '${metamodelKey}', which differs from the metamodel in this ZIP.`);
        }
        if (!project && !this.metamodelRegistry.hasMetamodel(metamodelKey)) {
            throw new Error(`Metamodel '${metamodelKey}' not found. Please load the metamodel first.`);
        }
        const savedName = typeof parsed.diagramName === 'string' ? parsed.diagramName.trim() : '';
        const instanceModel: InstanceModel = {
            metamodelKey, diagramId: randomUUID(),
            diagramName: (savedName || filename?.split(/[\\/]/).pop()?.replace(/\.json$/i, '').trim() || 'Diagram').slice(0, 100),
            instances: new Map(), rootInstances: new Set(), diagramTexts: []
        };
        for (const instanceObj of parsed.instances) {
            if (typeof instanceObj?.id !== 'string' || !instanceObj.id ||
                typeof instanceObj.eClassName !== 'string' || !instanceObj.eClassName) {
                if (project) throw new Error('The diagram contains an instance without an ID or class.');
                console.warn('Skipping invalid instance:', instanceObj);
                continue;
            }
            if (project && (!project.classes.has(instanceObj.eClassName) || instanceModel.instances.has(instanceObj.id))) {
                throw new Error(`The diagram has an unknown class or duplicate ID at instance '${instanceObj.id}' (${instanceObj.eClassName}).`);
            }

            const instance: EcoreInstance = {
                id: instanceObj.id,
                eClassName: instanceObj.eClassName,
                metamodelKey: instanceObj.metamodelKey || metamodelKey,
                attributes: new Map(),
                references: new Map(),
                position: instanceObj.position,
                nameLabelPosition: Number.isFinite(instanceObj.nameLabelPosition?.x) && Number.isFinite(instanceObj.nameLabelPosition?.y)
                    ? { x: instanceObj.nameLabelPosition.x, y: instanceObj.nameLabelPosition.y }
                    : undefined,
                nameLabelStyle: readDiagramTextStyle(instanceObj.nameLabelStyle),
                connectionAnchors: this.readConnectionAnchors(instanceObj.connectionAnchors),
                routingPoints: readRoutingPoints(instanceObj.routingPoints),
                size: instanceObj.size,
                componentBounds: instanceObj.componentBounds,
                hidden: instanceObj.hidden ?? false,
                isRoot: instanceObj.isRoot ?? false
            };

            if (instanceObj.attributes && typeof instanceObj.attributes === 'object') {
                for (const [key, value] of Object.entries(instanceObj.attributes)) {
                    instance.attributes.set(key, value);
                }
            }
            if (instanceObj.references && typeof instanceObj.references === 'object') {
                for (const [key, value] of Object.entries(instanceObj.references)) {
                    if (typeof value === 'string' || (Array.isArray(value) && value.every(v => typeof v === 'string'))) {
                        instance.references.set(key, value as string | string[]);
                    } else {
                        if (project) throw new Error(`Invalid reference '${key}' on instance '${instance.id}'.`);
                        console.warn(`Skipping invalid reference value for key '${key}':`, value);
                    }
                }
            }
            instanceModel.instances.set(instance.id, instance);
        }

        if (Array.isArray(parsed.rootInstances)) {
            for (const rootId of parsed.rootInstances) {
                if (instanceModel.instances.has(rootId)) {
                    instanceModel.rootInstances.add(rootId);
                }
            }
        }
        if (parsed.diagramTexts !== undefined) {
            if (!Array.isArray(parsed.diagramTexts)) throw new Error('Invalid diagram text list.');
            const ids = new Set(instanceModel.instances.keys());
            for (const text of parsed.diagramTexts) {
                if (!isDiagramText(text) || ids.has(text.id)) {
                    throw new Error('The diagram has invalid text or a duplicate element ID.');
                }
                ids.add(text.id);
                instanceModel.diagramTexts.push({
                    id: text.id, text: text.text, position: { ...text.position }, textStyle: readDiagramTextStyle(text.textStyle)
                });
            }
        }
        return instanceModel;
    }

    private readConnectionAnchors(value: any): EcoreInstance['connectionAnchors'] {
        const read = (anchor: any): ConnectionAnchor | undefined => {
            const { x, y } = anchor?.point ?? {};
            return typeof anchor?.instanceId === 'string' && Number.isFinite(x) && Number.isFinite(y)
                && x >= 0 && x <= 1 && y >= 0 && y <= 1
                ? { instanceId: anchor.instanceId, point: { x, y } }
                : undefined;
        };
        const source = read(value?.source);
        const target = read(value?.target);
        return source || target ? { source, target } : undefined;
    }

    installPreparedInstanceModel(instanceModel: InstanceModel): void {
        const names = new Set([...this.instanceModels.values()]
            .filter(model => model.metamodelKey === instanceModel.metamodelKey).map(model => model.diagramName));
        const name = instanceModel.diagramName;
        for (let suffix = 2; names.has(instanceModel.diagramName); suffix++) {
            instanceModel.diagramName = `${name} (${suffix})`;
        }
        this.storeInstanceModel(instanceModel);
        this.activeDiagramIds.set(instanceModel.metamodelKey, instanceModel.diagramId);
    }

    replaceActiveInstanceModel(instanceModel: InstanceModel): void {
        const active = this.getActiveInstanceModel();
        if (!active || active.metamodelKey !== instanceModel.metamodelKey) {
            throw new Error('The active diagram has changed.');
        }
        instanceModel.diagramId = active.diagramId;
        instanceModel.diagramName = active.diagramName;
        this.storeInstanceModel(instanceModel);
    }

    private storeInstanceModel(instanceModel: InstanceModel): void {
        this.instanceModels.set(instanceModel.diagramId, instanceModel);
        for (const id of instanceModel.instances.keys()) {
            this.instanceFactory.reserveId(id);
        }
    }
}
