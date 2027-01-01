import type { Point, RequestAction, ResponseAction } from '@eclipse-glsp/protocol';
import type { CreationContainerPath } from './ecore-actions';

export interface ConnectionEndpoint {
    instanceId: string;
    point?: Point;
}

export interface ConnectionAnchor extends ConnectionEndpoint {
    point: Point;
}

export interface InstanceConnectionChoice {
    flowClass: string;
    targetClass?: string;
}

export interface InstanceConnectionRequest extends RequestAction<InstanceConnectionResponse> {
    kind: 'instanceConnection';
    source: ConnectionEndpoint;
    target: ConnectionEndpoint | { position: Point; containerId?: string };
    graphicalClasses?: string[];
    creationContainers?: CreationContainerPath[];
    choice?: InstanceConnectionChoice;
}

export interface InstanceConnectionResponse extends ResponseAction {
    kind: 'instanceConnectionResponse';
    choices: InstanceConnectionChoice[];
    error?: string;
}
