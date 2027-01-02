import { Action, MessageAction, RequestAction, ResponseAction, SetDirtyStateAction, SetModelAction } from '@eclipse-glsp/protocol';
import { ActionHandler, CommandStack, GModelFactory, GModelRoot, ModelState } from '@eclipse-glsp/server';
import { inject, injectable } from 'inversify';
import { LoadInstanceAction } from '../ecore-actions';
import { InstanceModelStorage } from '../instance-model-storage';
import { MetamodelRegistry } from '../metamodel-registry';

type DiagramCommand = { command: 'list' } | { command: 'create'; name: string } |
    { command: 'open'; diagramId: string } | { command: 'load'; filename: string; content: string };
type InstanceDiagramsRequest = RequestAction<InstanceDiagramsResponse> & DiagramCommand;
interface InstanceDiagramsResponse extends ResponseAction {
    kind: 'instanceDiagramsResponse';
    diagrams: Array<{ id: string; name: string }>;
    activeId?: string;
    error?: string;
}

@injectable()
export class InstanceDiagramsActionHandler implements ActionHandler {
    readonly actionKinds = ['instanceDiagrams', LoadInstanceAction.KIND];

    @inject(InstanceModelStorage) private readonly instances: InstanceModelStorage;
    @inject(ModelState) private readonly state: ModelState;
    @inject(GModelFactory) private readonly factory: GModelFactory;
    @inject(MetamodelRegistry) private readonly metamodels: MetamodelRegistry;
    @inject(CommandStack) private readonly commands: CommandStack;

    execute(action: InstanceDiagramsRequest | LoadInstanceAction): Action[] {
        const legacy = LoadInstanceAction.is(action);
        const request: DiagramCommand = legacy ? { ...action, command: 'load' } : action;
        try {
            if (request.command === 'list') return [this.summary()];
            const key = this.metamodels.getActiveMetamodelKey();
            if (!key) throw new Error('Load or create a metamodel first.');

            switch (request.command) {
                case 'create': {
                    const name = typeof request.name === 'string' ? request.name.trim() : '';
                    if (!name || name.length > 100) throw new Error('Enter a diagram name between 1 and 100 characters.');
                    this.instances.createInstanceModel(key, name);
                    this.instances.ensureRootContainers();
                    break;
                }
                case 'open':
                    this.instances.openInstanceDiagram(request.diagramId);
                    break;
                case 'load': {
                    const result = this.instances.loadInstanceModel(request.content, request.filename);
                    if (!result.success) throw new Error(result.message);
                    break;
                }
                default:
                    throw new Error('Unknown diagram command.');
            }

            this.state.set('viewMode', 'instance');
            this.factory.createModel();
            const root = this.state.get<GModelRoot>('gmodel');
            if (!root) throw new Error('The active diagram could not be displayed.');
            // This model update is independent of the catalog response.
            const actions: Action[] = [
                SetModelAction.create(root, { responseId: undefined }),
                SetDirtyStateAction.create(this.commands.isDirty, { reason: 'external' })
            ];
            actions.push(legacy ? MessageAction.create('Instance model loaded successfully.', { severity: 'INFO' }) : this.summary());
            return actions;
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            return [legacy ? MessageAction.create(message, { severity: 'ERROR' }) : this.summary(message)];
        }
    }

    private summary(error?: string): InstanceDiagramsResponse {
        return {
            kind: 'instanceDiagramsResponse', responseId: '',
            diagrams: this.instances.getInstanceDiagrams().map(({ diagramId, diagramName }) => ({ id: diagramId, name: diagramName })),
            activeId: this.instances.getActiveInstanceModel()?.diagramId,
            error
        };
    }
}
