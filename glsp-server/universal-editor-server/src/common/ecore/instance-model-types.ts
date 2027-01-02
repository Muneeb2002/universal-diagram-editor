/**
 * @author Abigail Sotomayor <s205720@dtu.dk>
 */
import type { DiagramText } from './diagram-text';
import type { DiagramTextStyle } from './diagram-text-style';
import type { ConnectionAnchor } from './instance-connection-actions';
import type { Point } from '@eclipse-glsp/protocol';

export const INSTANCE_NAME_LABEL_TYPE = 'label:instance-name';
export const DEFAULT_INSTANCE_NAME_POSITION = { x: 5, y: 5 };
export const DEFAULT_ARC_NAME_OFFSET = { x: 0, y: 0 };

export interface EcoreInstance {
    id: string;
    
    eClassName: string;
    
    metamodelKey: string;
    
    attributes: Map<string, any>;
    
    references: Map<string, string | string[]>;
    
    position?: { x: number; y: number };

    /** Relative to the node's origin or the midpoint of the routed edge. */
    nameLabelPosition?: { x: number; y: number };
    nameLabelStyle?: DiagramTextStyle;

    connectionAnchors?: { source?: ConnectionAnchor; target?: ConnectionAnchor };

    /** Manual bends of an edge in diagram coordinates. */
    routingPoints?: Point[];
    
    size?: { width: number; height: number };

    componentBounds?: Record<string, { x: number; y: number; width: number; height: number }>;

    hidden?: boolean;

    isRoot?: boolean;
}

export interface InstanceModel {
    diagramId: string;
    diagramName: string;
    metamodelKey: string;
    
    instances: Map<string, EcoreInstance>;
    
    rootInstances: Set<string>;

    diagramTexts: DiagramText[];
}

export class InstanceFactory {
    private instanceCounter = 0;

    copy(): InstanceFactory {
        const factory = new InstanceFactory();
        factory.instanceCounter = this.instanceCounter;
        return factory;
    }

    createInstance(
        eClassName: string,
        metamodelKey: string,
        position?: { x: number; y: number },
        options?: { hidden?: boolean; isRoot?: boolean }
    ): EcoreInstance {
        const id = this.generateInstanceId(eClassName);
        
        return {
            id,
            eClassName,
            metamodelKey,
            attributes: new Map(),
            references: new Map(),
            position,
            hidden: options?.hidden ?? false,
            isRoot: options?.isRoot ?? false
        };
    }

    private generateInstanceId(eClassName: string): string {
        this.instanceCounter++;
        return `${eClassName}_${this.instanceCounter}`;
    }

    reserveId(id: string): void {
        const suffix = id.match(/_(\d+)$/);
        if (suffix) {
            const number = Number(suffix[1]);
            if (Number.isSafeInteger(number) && number < Number.MAX_SAFE_INTEGER) {
                this.instanceCounter = Math.max(this.instanceCounter, number);
            }
        }
    }

    resetCounter(): void {
        this.instanceCounter = 0;
    }
}
