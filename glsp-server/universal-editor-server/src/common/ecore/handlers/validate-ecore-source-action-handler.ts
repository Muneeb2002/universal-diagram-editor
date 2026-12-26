import { RequestAction, ResponseAction } from '@eclipse-glsp/protocol';
import { ActionHandler } from '@eclipse-glsp/server';
import { injectable } from 'inversify';
import { EcoreImportError, EcoreUploadFile, importEcoreFiles } from '../ecore-xmi-import';

interface ValidateEcoreSourceResponse extends ResponseAction {
    kind: 'validateEcoreSourceResponse';
    warnings: string[];
    error?: { message: string; filename?: string; line?: number; column?: number };
}

interface ValidateEcoreSourceAction extends RequestAction<ValidateEcoreSourceResponse> {
    files: EcoreUploadFile[];
}

@injectable()
export class ValidateEcoreSourceActionHandler implements ActionHandler {
    readonly actionKinds = ['validateEcoreSource'];

    execute(action: ValidateEcoreSourceAction): ValidateEcoreSourceResponse[] {
        const response: ValidateEcoreSourceResponse = {
            kind: 'validateEcoreSourceResponse',
            responseId: action.requestId,
            warnings: []
        };
        try {
            if (!Array.isArray(action.files) || action.files.length === 0) {
                throw new Error('Load at least one Ecore file.');
            }
            response.warnings = importEcoreFiles(action.files).warnings;
        } catch (error) {
            if (error instanceof EcoreImportError) {
                const file = action.files.find(entry => entry.filename === error.filename);
                const lines = file && error.offset !== undefined ? file.content.slice(0, error.offset).split(/\r\n|\n|\r/) : undefined;
                response.error = {
                    message: error.detail, filename: error.filename,
                    line: lines?.length, column: lines ? lines[lines.length - 1].length + 1 : undefined
                };
            } else {
                response.error = { message: error instanceof Error ? error.message : String(error) };
            }
        }
        return [response];
    }
}
