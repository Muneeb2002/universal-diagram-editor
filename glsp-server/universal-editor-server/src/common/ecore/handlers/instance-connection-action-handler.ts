import { injectable, inject } from 'inversify';
import { ActionHandler, GModelFactory, GModelRoot, ModelState } from '@eclipse-glsp/server';
import { Action, UpdateModelAction } from '@eclipse-glsp/protocol';
import type { InstanceConnectionRequest, InstanceConnectionResponse } from '../instance-connection-actions';
import { InstanceConnectionService } from '../instance-connection-service';

@injectable()
export class InstanceConnectionActionHandler implements ActionHandler {
    actionKinds = ['instanceConnection'];

    @inject(InstanceConnectionService)
    private readonly connections: InstanceConnectionService;

    @inject(ModelState)
    private readonly state: ModelState;

    @inject(GModelFactory)
    private readonly factory: GModelFactory;

    async execute(action: InstanceConnectionRequest): Promise<Action[]> {
        const response: InstanceConnectionResponse = {
            kind: 'instanceConnectionResponse', responseId: action.requestId, choices: []
        };
        try {
            if (this.state.get('viewMode') !== 'instance') throw new Error('Open an instance diagram before creating a connection.');
            if (!action.choice) {
                response.choices = this.connections.getChoices(action);
                return [response];
            }

            this.connections.connect(action, action.choice, () => this.factory.createModel());
            const root = this.state.get('gmodel') as GModelRoot;
            return [UpdateModelAction.create(root, { animate: false }), response];
        } catch (error) {
            response.error = error instanceof Error ? error.message : String(error);
            return [response];
        }
    }
}
