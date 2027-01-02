/**
 * @author Abigail Sotomayor <s205720@dtu.dk>
 */
import { injectable, inject } from 'inversify';
import { ActionHandler, ModelState, GModelFactory, GModelSerializer, GModelRoot } from '@eclipse-glsp/server';
import { Action, SetModelAction } from '@eclipse-glsp/protocol';
import { LoadMetamodelAction, LoadMetamodelResponse, ClassInfo } from '../ecore-actions';
import { EcoreParser } from '../ecore-parser';
import { MetamodelRegistry } from '../metamodel-registry';
import { DiagramPositionStorage } from '../diagram-position-storage';
import { importEcoreFiles } from '../ecore-xmi-import';
import { isEAttribute, isEReference } from '../ecore-types';
import { InstanceModelStorage } from '../instance-model-storage';
import { ShapeConfig, ShapeMappingStorage } from '../shape-mapping-storage';
import type { InstanceModel } from '../instance-model-types';

function isProjectShape(config: ShapeConfig | undefined): boolean {
    return !!config && typeof config.type === 'string' &&
        (config.components === undefined || (Array.isArray(config.components) && config.components.every(isProjectShape)));
}

@injectable()
export class LoadMetamodelActionHandler implements ActionHandler {
    actionKinds = [LoadMetamodelAction.KIND];

    @inject(EcoreParser)
    protected ecoreParser: EcoreParser;

    @inject(MetamodelRegistry)
    protected metamodelRegistry: MetamodelRegistry;

    @inject(ModelState)
    protected modelState: ModelState;

    @inject(GModelFactory)
    protected gmodelFactory: GModelFactory;

    @inject(GModelSerializer)
    protected gmodelSerializer: GModelSerializer;

    @inject(DiagramPositionStorage)
    protected diagramPositionStorage: DiagramPositionStorage;

    @inject(InstanceModelStorage)
    protected instanceStorage: InstanceModelStorage;

    @inject(ShapeMappingStorage)
    protected shapeMappings: ShapeMappingStorage;

    async execute(action: LoadMetamodelAction): Promise<Action[]> {
        try {
            const files = action.files ?? [{ filename: action.filename, content: action.content }];
            const first = files[0];
            if (!first) {
                throw new Error('Select at least one metamodel file');
            }
            const isXml = files.length > 1 || first.content.trimStart().startsWith('<');
            const jsonObject = isXml ? undefined : JSON.parse(first.content);
            const { model: ecoreModel, warnings } = isXml
                ? importEcoreFiles(files)
                : { model: await this.ecoreParser.parseEcoreJson(first.content), warnings: [] };
            
            // Generate a key for the metamodel (use filename or nsURI)
            let metamodelKey = action.filename.replace(/\.(json|ecore)$/i, '');
            if (isXml) {
                const nsURIs = ecoreModel.ePackages.map(pkg => pkg.get('nsURI')).sort();
                metamodelKey = nsURIs.length === 1 ? nsURIs[0] : `ecore:${JSON.stringify(nsURIs)}`;
            } else if (ecoreModel.ePackages[0]?.nsURI) {
                metamodelKey = ecoreModel.ePackages[0].nsURI;
            }

            // Validate every member of a project against the new metamodel before activating it.
            const project = action.project;
            let diagrams: InstanceModel[] = [];
            if (project) {
                const classifiers = this.metamodelRegistry.getAllEClasses(ecoreModel);
                const classes = new Set<string>(classifiers.map(cls => cls.get?.('name') ?? cls.name));
                const concrete = new Set<string>(classifiers
                    .filter(cls => !(cls.get?.('abstract') ?? cls.abstract) && !(cls.get?.('interface') ?? cls.interface))
                    .map(cls => cls.get?.('name') ?? cls.name));
                if (project.graphicalClasses && (!Array.isArray(project.graphicalClasses) ||
                    project.graphicalClasses.some(name => !concrete.has(name)))) {
                    throw new Error('The graphical model lists classes that are missing or cannot be instantiated.');
                }
                const mappedClasses = project.graphicalClasses ? new Set(project.graphicalClasses) : concrete;
                if (!Array.isArray(project.mappings) || project.mappings.some(mapping =>
                    !mapping || !mappedClasses.has(mapping.className) || !isProjectShape(mapping.shapeConfig))) {
                    throw new Error('A mapping targets a class outside the project’s graphical model or has invalid shape settings.');
                }
                const files = project.diagrams ?? (project.diagram === undefined ? [] : [{ filename: 'diagram.json', content: project.diagram }]);
                diagrams = files.map(file => this.instanceStorage.prepareInstanceModel(file.content, { metamodelKey, classes }, file.filename));
            }

            const positions = jsonObject?.diagramPositions;
            if ((positions && typeof positions === 'object') || project) {
                this.diagramPositionStorage.restorePositions(new Map(Object.entries(positions ?? {})));
            }

            // Register the metamodel
            this.metamodelRegistry.registerMetamodel(metamodelKey, ecoreModel);

            // Set as active if requested
            if (action.setAsActive !== false) {
                this.metamodelRegistry.setActiveMetamodel(metamodelKey);
                this.diagramPositionStorage.restoreRoutes(new Map());

                // Update model state to trigger visualization
                this.modelState.set('ecoreModel', ecoreModel);
                this.modelState.set('sourceContent', action.content); // Store for future reloads
                this.modelState.set('sourceUri', action.filename);
                this.modelState.set('ecoreSourceFiles', isXml ? files : undefined);
                this.modelState.set('modelType', 'ecore');
                this.modelState.set('viewMode', diagrams.length ? 'instance' : 'metamodel');
                if (project) this.shapeMappings.updateMappings(project.mappings);
                for (const diagram of diagrams) this.instanceStorage.installPreparedInstanceModel(diagram);
                if (diagrams.length) this.instanceStorage.openInstanceDiagram(diagrams[0].diagramId);
            }

            // Get all class information
            const allClasses = this.metamodelRegistry.getAllEClasses();
            const classInfo: ClassInfo[] = allClasses.map(c => {
                const className = c.get ? c.get('name') : c.name;
                const isAbstract = c.get ? c.get('abstract') : c.abstract;
                const isInterface = c.get ? c.get('interface') : c.interface;
                
                // Extract supertypes
                const eSuperTypes = c.get ? c.get('eSuperTypes') : c.eSuperTypes;
                const superTypeNames: string[] = [];
                if (eSuperTypes) {
                    let superTypes: any[] = [];
                    if (Array.isArray(eSuperTypes)) {
                        superTypes = eSuperTypes;
                    } else if (eSuperTypes.forEach) {
                        eSuperTypes.forEach((st: any) => superTypes.push(st));
                    }
                    
                    for (const superType of superTypes) {
                        const stName = superType.get ? superType.get('name') : superType.name;
                        if (stName) {
                            superTypeNames.push(stName);
                        }
                    }
                }
                
                // Extract structural features - handle both eStructuralFeatures and separate eAttributes/eReferences
                const structuralFeatures = c.get ? c.get('eStructuralFeatures') : c.eStructuralFeatures;
                const eAttributes = c.get ? c.get('eAttributes') : c.eAttributes;
                const eReferences = c.get ? c.get('eReferences') : c.eReferences;
                const attributes: any[] = [];
                const references: any[] = [];
                
                // Process attributes
                if (eAttributes) {
                    let attrs: any[] = [];
                    if (Array.isArray(eAttributes)) {
                        attrs = eAttributes;
                    } else if (eAttributes.forEach) {
                        eAttributes.forEach((f: any) => attrs.push(f));
                    }
                    
                    for (const attr of attrs) {
                        const name = attr.get ? attr.get('name') : attr.name;
                        const lowerBound = attr.get ? attr.get('lowerBound') : attr.lowerBound;
                        const upperBound = attr.get ? attr.get('upperBound') : attr.upperBound;
                        const unique = attr.get ? attr.get('unique') : attr.unique;
                        const ordered = attr.get ? attr.get('ordered') : attr.ordered;
                        
                        const eType = attr.get ? attr.get('eType') : attr.eType;
                        const typeName = eType ? (eType.get ? eType.get('name') : eType.name) : 'EString';
                        
                        attributes.push({
                            name,
                            type: typeName,
                            lowerBound: lowerBound || 0,
                            upperBound: upperBound || 1,
                            unique: unique !== false,
                            ordered: ordered === true
                        });
                    }
                }
                
                // Process references
                if (eReferences) {
                    let refs: any[] = [];
                    if (Array.isArray(eReferences)) {
                        refs = eReferences;
                    } else if (eReferences.forEach) {
                        eReferences.forEach((f: any) => refs.push(f));
                    }
                    
                    for (const ref of refs) {
                        const name = ref.get ? ref.get('name') : ref.name;
                        const lowerBound = ref.get ? ref.get('lowerBound') : ref.lowerBound;
                        const upperBound = ref.get ? ref.get('upperBound') : ref.upperBound;
                        const unique = ref.get ? ref.get('unique') : ref.unique;
                        const ordered = ref.get ? ref.get('ordered') : ref.ordered;
                        
                        const eType = ref.get ? ref.get('eType') : ref.eType;
                        const typeName = eType ? (eType.get ? eType.get('name') : eType.name) : 'EString';
                        
                        const containment = ref.get ? ref.get('containment') : ref.containment;
                        const container = ref.get ? ref.get('container') : ref.container;
                        
                        references.push({
                            name,
                            type: typeName,
                            lowerBound: lowerBound || 0,
                            upperBound: upperBound || 1,
                            containment: containment === true,
                            container: container === true,
                            unique: unique !== false,
                            ordered: ordered === true
                        });
                    }
                }
                
                // Fallback: if eStructuralFeatures exists, process it (for other metamodel formats)
                if (structuralFeatures && !eAttributes && !eReferences) {
                    let features: any[] = [];
                    if (Array.isArray(structuralFeatures)) {
                        features = structuralFeatures;
                    } else if (structuralFeatures.forEach) {
                        structuralFeatures.forEach((f: any) => features.push(f));
                    }
                    
                    for (const feature of features) {
                        const name = feature.get ? feature.get('name') : feature.name;
                        const lowerBound = feature.get ? feature.get('lowerBound') : feature.lowerBound;
                        const upperBound = feature.get ? feature.get('upperBound') : feature.upperBound;
                        const unique = feature.get ? feature.get('unique') : feature.unique;
                        const ordered = feature.get ? feature.get('ordered') : feature.ordered;
                        
                        const eType = feature.get ? feature.get('eType') : feature.eType;
                        const typeName = eType ? (eType.get ? eType.get('name') : eType.name) : 'EString';
                        
                        const containment = feature.get ? feature.get('containment') : feature.containment;
                        const container = feature.get ? feature.get('container') : feature.container;
                        
                        if (isEAttribute(feature)) {
                            attributes.push({
                                name,
                                type: typeName,
                                lowerBound: lowerBound || 0,
                                upperBound: upperBound || 1,
                                unique: unique !== false,
                                ordered: ordered === true
                            });
                        } else if (isEReference(feature)) {
                            references.push({
                                name,
                                type: typeName,
                                lowerBound: lowerBound || 0,
                                upperBound: upperBound || 1,
                                containment: containment === true,
                                container: container === true,
                                unique: unique !== false,
                                ordered: ordered === true
                            });
                        }
                    }
                }
                
                return {
                    className,
                    isAbstract: isAbstract === true,
                    isInterface: isInterface === true,
                    eSuperTypes: superTypeNames.length > 0 ? superTypeNames : undefined,
                    attributes,
                    references
                };
            });

            const classNames = classInfo
                .filter(c => !c.isAbstract)
                .map(c => c.className);

            // Get all enum names
            const allEnums = this.metamodelRegistry.getAllEEnums();
            const enumNames = allEnums.map(e => {
                return e.get ? e.get('name') : e.name;
            }).filter((name): name is string => !!name);


            // Create the GModel
            this.gmodelFactory.createModel();

            // Get the created model
            const gmodel = this.modelState.get('gmodel') as GModelRoot;
            if (gmodel) {
                const response = LoadMetamodelResponse.create(
                    true,
                    metamodelKey,
                    `Loaded '${action.filename}' with ${classInfo.length} classes`,
                    classNames,
                    classInfo,
                    enumNames,
                    this.metamodelRegistry.getPackageInfo()
                );
                response.responseId = action.requestId;
                response.warnings = warnings;
                // A SetModel with a string responseId would also be correlated with the upload request by GLSP.
                const modelUpdate = SetModelAction.create(gmodel, { responseId: undefined });
                return [modelUpdate, response];
            } else {
                throw new Error('Failed to create GModel');
            }
        } catch (error) {
            const response = LoadMetamodelResponse.create(
                false,
                '',
                error instanceof Error ? error.message : String(error)
            );
            response.responseId = action.requestId;
            return [response];
        }
    }
}
