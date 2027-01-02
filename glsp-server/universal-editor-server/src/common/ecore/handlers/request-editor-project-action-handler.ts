import { Action, ResponseAction } from '@eclipse-glsp/protocol';
import { ActionHandler, ModelState } from '@eclipse-glsp/server';
import { inject, injectable } from 'inversify';
import { DiagramPositionStorage } from '../diagram-position-storage';
import type { EcoreUploadFile } from '../ecore-xmi-import';
import { InstanceModelStorage } from '../instance-model-storage';
import { MetamodelRegistry } from '../metamodel-registry';
import { ShapeMappingStorage } from '../shape-mapping-storage';

interface RequestEditorProjectAction extends Action {
    requestId: string;
    includeEcoreSources?: boolean;
    includeAllDiagrams?: boolean;
}

interface EditorProjectResponse extends ResponseAction {
    metamodels?: EcoreUploadFile[];
    mappings?: string;
    diagram?: string;
    diagrams?: string[];
    error?: string;
}

@injectable()
export class RequestEditorProjectActionHandler implements ActionHandler {
    readonly actionKinds = ['requestEditorProject'];

    @inject(ModelState)
    protected modelState: ModelState;

    @inject(MetamodelRegistry)
    protected metamodelRegistry: MetamodelRegistry;

    @inject(InstanceModelStorage)
    protected instanceStorage: InstanceModelStorage;

    @inject(ShapeMappingStorage)
    protected shapeMappings: ShapeMappingStorage;

    @inject(DiagramPositionStorage)
    protected positions: DiagramPositionStorage;

    execute(action: RequestEditorProjectAction): EditorProjectResponse[] {
        const response = { kind: 'editorProjectResponse', responseId: action.requestId };
        try {
            const metamodel = this.metamodelRegistry.getActiveMetamodel();
            if (!metamodel) throw new Error('Load a metamodel before downloading a project.');
            let metamodels = action.includeEcoreSources
                ? this.modelState.get<EcoreUploadFile[]>('ecoreSourceFiles') : undefined;
            if (!metamodels?.length) {
                const json = JSON.parse(this.metamodelRegistry.serializeMetamodelToJSON(metamodel));
                if (!json.ePackages?.length) throw new Error('The active metamodel could not be serialized.');
                json.diagramPositions = Object.fromEntries(this.positions.getAllPositions());
                const source = this.modelState.get<string>('sourceUri')?.split(/[\\/]/).pop();
                const filename = source && /\.json$/i.test(source) ? source : 'metamodel.json';
                metamodels = [{ filename, content: JSON.stringify(json, null, 2) }];
            }
            const mappings = { version: '1.0', mappings: this.shapeMappings.getMappings() };
            const active = this.instanceStorage.getActiveInstanceModel();
            const diagrams = action.includeAllDiagrams && active
                ? [active, ...this.instanceStorage.getInstanceDiagrams().filter(model => model !== active)]
                    .map(model => this.instanceStorage.serializeInstanceModel(model))
                : undefined;
            return [{
                ...response, metamodels,
                mappings: JSON.stringify(mappings, null, 2),
                diagram: action.includeAllDiagrams ? undefined : this.instanceStorage.serializeActiveInstanceModel(),
                diagrams
            }];
        } catch (error) {
            return [{ ...response, error: error instanceof Error ? error.message : String(error) }];
        }
    }
}
