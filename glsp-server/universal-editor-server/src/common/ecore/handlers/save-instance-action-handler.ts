/**
 * @author Abigail Sotomayor <s205720@dtu.dk>
 */
import { injectable, inject } from 'inversify';
import { ActionHandler, CommandStack } from '@eclipse-glsp/server';
import { Action, MessageAction, SetDirtyStateAction } from '@eclipse-glsp/protocol';
import { SaveInstanceAction } from '../ecore-actions';
import { InstanceModelStorage } from '../instance-model-storage';

@injectable()
export class SaveInstanceActionHandler implements ActionHandler {
    actionKinds = [SaveInstanceAction.KIND];

    @inject(InstanceModelStorage)
    protected instanceStorage: InstanceModelStorage;

    @inject(CommandStack)
    private readonly commands: CommandStack;

    async execute(action: SaveInstanceAction): Promise<Action[]> {
        console.log('SaveInstanceActionHandler.execute()', action);

        try {
            const result = this.instanceStorage.saveInstanceModel(action.filename);
            if (result.success) {
                this.commands.saveIsDone();
                console.log(`Instance model saved to ${result.filePath}`);
                return [
                    SetDirtyStateAction.create(this.commands.isDirty, { reason: 'save' }),
                    MessageAction.create(
                        `Instance model saved successfully to ${result.filePath}`,
                        { severity: 'INFO' }
                    )
                ];
            } else {
                return [
                    MessageAction.create(
                        result.message,
                        { severity: 'ERROR' }
                    )
                ];
            }
        } catch (error) {
            console.error('Error saving instance model:', error);
            return [
                MessageAction.create(
                    `Error saving instance model: ${error instanceof Error ? error.message : String(error)}`,
                    { severity: 'ERROR' }
                )
            ];
        }
    }
}

