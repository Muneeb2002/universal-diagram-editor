import { injectable, inject } from 'inversify';
import type { ConnectionAnchor, InstanceConnectionChoice, InstanceConnectionRequest } from './instance-connection-actions';
import { InstanceModelStorage } from './instance-model-storage';
import type { EcoreInstance } from './instance-model-types';
import { MetamodelRegistry } from './metamodel-registry';
import { ShapeMapping, ShapeMappingStorage } from './shape-mapping-storage';

const BPMN_COMMON_PACKAGE = 'http://www.omg.org/spec/BPMN/20100524/MODEL-XMI/common';
type CreationOptions = NonNullable<Parameters<InstanceModelStorage['createInstance']>[2]>;
type FlowMapping = ShapeMapping & { sourceReferenceName: string; targetReferenceName: string };

function isFlowMapping(mapping: ShapeMapping): mapping is FlowMapping {
    return !!mapping.sourceReferenceName && !!mapping.targetReferenceName
        && mapping.sourceReferenceName !== mapping.targetReferenceName;
}

@injectable()
export class InstanceConnectionService {
    @inject(InstanceModelStorage)
    private readonly storage: InstanceModelStorage;

    @inject(ShapeMappingStorage)
    private readonly mappings: ShapeMappingStorage;

    @inject(MetamodelRegistry)
    private readonly registry: MetamodelRegistry;

    getChoices(request: InstanceConnectionRequest): InstanceConnectionChoice[] {
        const source = this.requireAnchor(request.source);
        const target = 'instanceId' in request.target ? this.requireAnchor(request.target) : undefined;
        const flows = this.mappings.getMappings().filter((mapping): mapping is FlowMapping =>
            !mapping.enumAttribute && isFlowMapping(mapping) && this.canCreate(mapping.className, request)
        );
        const targets = target ? [target.eClassName] : this.registry.getAllEClasses()
            .map(cls => (cls.get ? cls.get('name') : cls.name) as string)
            .filter(name => this.canCreate(name, request) && this.isNodeClass(name));

        const choices = this.storage.withInstanceModelCopy(false, () => {
            const available: InstanceConnectionChoice[] = [];
            this.storage.ensureRootContainers();
            for (const targetClass of new Set(targets)) {
                for (const mapping of flows) {
                    if (!this.acceptsClasses(mapping, source.eClassName, targetClass)) continue;
                    const choice = { flowClass: mapping.className, targetClass: target ? undefined : targetClass };
                    try {
                        // Check containment and multiplicities with the same creation path used at commit.
                        this.storage.withInstanceModelCopy(false, () => this.create(request, choice, mapping, true));
                        available.push(choice);
                    } catch {
                        // A valid class pair can still be unavailable in the current diagram.
                    }
                }
            }
            return available;
        });
        return choices.sort((a, b) => (a.targetClass ?? '').localeCompare(b.targetClass ?? '') || a.flowClass.localeCompare(b.flowClass));
    }

    connect(request: InstanceConnectionRequest, choice: InstanceConnectionChoice, publish: () => void): void {
        const mapping = this.mappings.getMapping(choice.flowClass);
        if (!mapping || !isFlowMapping(mapping)) throw new Error('The flow mapping is no longer available.');
        this.storage.withInstanceModelCopy(true, () => {
            this.storage.ensureRootContainers();
            this.create(request, choice, mapping, false);
            publish();
        });
    }

    private create(request: InstanceConnectionRequest, choice: InstanceConnectionChoice, mapping: FlowMapping, preview: boolean): void {
        const source = this.requireAnchor(request.source);
        const targetPin = 'instanceId' in request.target ? request.target : undefined;
        const existingTarget = targetPin ? this.requireAnchor(targetPin) : undefined;
        const targetClass = existingTarget?.eClassName ?? choice.targetClass;
        if (!targetClass || !this.canCreate(mapping.className, request) ||
            !this.acceptsClasses(mapping, source.eClassName, targetClass)) {
            throw new Error('The flow does not allow these endpoint types.');
        }
        const target = existingTarget ?? this.createTarget(request, targetClass, source, preview);
        const placement = this.getFlowPlacement(mapping, source, target, request);
        const edge = this.storage.createInstance(mapping.className, undefined, {
            ...placement,
            graphicalClasses: request.graphicalClasses,
            skipRootSetup: true,
            skipLayout: true,
            initialReferences: {
                [mapping.sourceReferenceName]: source.id,
                [mapping.targetReferenceName]: target.id
            }
        });
        this.storage.checkRequiredReferences(edge);
        if (!existingTarget) this.storage.checkRequiredReferences(target);
        edge.connectionAnchors = { source: request.source, target: targetPin };
    }

    private canCreate(className: string, request: InstanceConnectionRequest): boolean {
        const cls = this.registry.findEClass(className);
        return !!cls && !(cls.get ? cls.get('abstract') : cls.abstract) && !(cls.get ? cls.get('interface') : cls.interface) &&
            (!request.graphicalClasses || request.graphicalClasses.includes(className));
    }

    private isNodeClass(className: string): boolean {
        const mapping = this.mappings.getMapping(className);
        return !mapping || !isFlowMapping(mapping);
    }

    private requireAnchor(anchor: ConnectionAnchor): EcoreInstance {
        const instance = this.storage.getInstance(anchor.instanceId);
        const points = instance && this.storage.getInstanceShapeMapping(instance)?.shapeConfig.connectionPoints;
        if (!instance || instance.hidden || !this.isNodeClass(instance.eClassName) ||
            !points?.some(point => point.x === anchor.point?.x && point.y === anchor.point?.y)) {
            throw new Error('That connection point is no longer available.');
        }
        return instance;
    }

    private acceptsClasses(mapping: FlowMapping, sourceClass: string, targetClass: string): boolean {
        const matches = (actual: string, expected?: string): boolean =>
            !expected || this.storage.isSubtypeOf(actual, expected);
        const refs = this.storage.getReferenceFeatures(mapping.className);
        const accepts = (name: string, endpoint: string): boolean => refs.some(ref =>
            ref.name === name && !ref.containment && ref.upperBound !== 0 &&
            !!ref.type && matches(endpoint, ref.type)
        );
        return accepts(mapping.sourceReferenceName, sourceClass) && accepts(mapping.targetReferenceName, targetClass)
            && matches(sourceClass, mapping.sourceClass) && matches(targetClass, mapping.targetClass)
            && (!mapping.sourceTargetPairs?.length || mapping.sourceTargetPairs.some(pair =>
                matches(sourceClass, pair.sourceClass) && matches(targetClass, pair.targetClass)));
    }

    private createTarget(request: InstanceConnectionRequest, className: string, source: EcoreInstance, preview: boolean): EcoreInstance {
        if ('instanceId' in request.target || !this.canCreate(className, request) || !this.isNodeClass(className)) {
            throw new Error('Choose an available node type for the new endpoint.');
        }
        const { position, containerId } = request.target;
        if (!Number.isFinite(position?.x) || !Number.isFinite(position?.y)) throw new Error('Invalid diagram position.');
        const hit = containerId ? this.storage.getInstance(containerId) : undefined;
        const parents = this.getDiagramAncestors(hit);
        let placement: CreationOptions;
        if (this.isBpmn && (className === 'Participant' || this.storage.isSubtypeOf(className, 'FlowNode'))) {
            placement = this.getBpmnTargetPlacement(className, parents, source, request);
        } else {
            placement = this.getGenericPlacement(className, [...parents, ...this.getDiagramAncestors(source)], request);
        }
        return this.storage.createInstance(className, position, {
            ...placement, graphicalClasses: request.graphicalClasses, useDiagramPosition: true, skipRootSetup: true, skipLayout: preview
        });
    }

    private getDiagramAncestors(instance?: EcoreInstance): EcoreInstance[] {
        const ancestors: EcoreInstance[] = [];
        const visited = new Set<string>();
        while (instance && !visited.has(instance.id)) {
            ancestors.push(instance);
            visited.add(instance.id);
            instance = this.storage.getDiagramParent(instance.id);
        }
        return ancestors;
    }

    private getGenericPlacement(
        className: string, parents: EcoreInstance[], request: InstanceConnectionRequest, assignedRefs: string[] = []
    ): CreationOptions {
        const refs = this.storage.getReferenceFeatures(className).filter(ref => !ref.containment && ref.lowerBound > 0 && ref.upperBound === 1);
        const required = refs.length === 1 && !assignedRefs.includes(refs[0].name) ? refs[0] : undefined;
        const placementTarget = required && parents.find(parent => this.storage.isSubtypeOf(parent.eClassName, required.type));
        const placement: CreationOptions = placementTarget
            ? { placementReferenceName: required.name, placementTargetId: placementTarget.id }
            : {};
        for (const parent of parents) {
            const ref = this.getContainment(parent.eClassName, className);
            if (ref) return { ...placement, containerInstanceId: parent.id, containmentReferenceName: ref };
        }
        for (const path of request.creationContainers ?? []) {
            const owner = path.steps.at(-1)?.className ?? path.rootClass;
            const ref = this.getContainment(owner, className);
            if (ref) return { ...placement, defaultContainerPath: path, containmentReferenceName: ref };
        }
        return placement;
    }

    private getContainment(owner: string, child: string): string | undefined {
        return this.storage.getReferenceFeatures(owner).find(ref =>
            ref.containment && ref.upperBound !== 0 && this.storage.isSubtypeOf(child, ref.type)
        )?.name;
    }

    private get isBpmn(): boolean {
        return !!this.registry.findEPackage(BPMN_COMMON_PACKAGE);
    }

    private getBpmnTargetPlacement(
        className: string, parents: EcoreInstance[], source: EcoreInstance, request: InstanceConnectionRequest
    ): CreationOptions {
        if (className === 'Participant') {
            if (parents.some(parent => parent.eClassName === 'Participant')) {
                throw new Error('Drop outside the existing pool to create another pool.');
            }
            return {};
        }
        const parentClass = request.graphicalClasses && !request.graphicalClasses.includes('Lane') ? 'Participant' : 'Lane';
        const candidates = parents.some(parent => parent.eClassName === 'Participant')
            ? parents : this.getDiagramAncestors(source);
        const parent = candidates.find(candidate => candidate.eClassName === parentClass);
        if (!parent) throw new Error('Drop in a lane or pool to create a BPMN flow node.');
        return { containerInstanceId: parent.id };
    }

    private getFlowPlacement(
        mapping: FlowMapping, source: EcoreInstance, target: EcoreInstance, request: InstanceConnectionRequest
    ): CreationOptions {
        if (this.isBpmn && mapping.className === 'SequenceFlow') {
            const owner = this.storage.getContainingInstance(source.id);
            if (!owner || owner.id !== this.storage.getContainingInstance(target.id)?.id ||
                this.storage.isSubtypeOf(source.eClassName, 'EndEvent') ||
                this.storage.isSubtypeOf(target.eClassName, 'StartEvent') ||
                this.storage.isSubtypeOf(target.eClassName, 'BoundaryEvent')) {
                throw new Error('A sequence flow requires compatible endpoints in the same process or subprocess.');
            }
            return { containerInstanceId: owner.id, containmentReferenceName: 'flowElements' };
        }
        if (this.isBpmn && mapping.className === 'MessageFlow') {
            const findPool = (instance: EcoreInstance): EcoreInstance | undefined =>
                this.getDiagramAncestors(instance).find(parent => parent.eClassName === 'Participant');
            const from = findPool(source);
            const to = findPool(target);
            const collaboration = from && this.storage.getContainingInstance(from.id);
            if (!from || !to || from.id === to.id || !collaboration ||
                collaboration.id !== this.storage.getContainingInstance(to.id)?.id) {
                throw new Error('A message flow requires endpoints in different pools in the same collaboration.');
            }
            return { containerInstanceId: collaboration.id, containmentReferenceName: 'messageFlows' };
        }
        return this.getGenericPlacement(mapping.className, this.getDiagramAncestors(source), request, [
            mapping.sourceReferenceName, mapping.targetReferenceName
        ]);
    }
}
