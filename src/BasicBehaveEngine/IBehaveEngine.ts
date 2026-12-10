import { IInteractivityFlow } from "./types/InteractivityGraph";
import {BehaveEngineNode} from "./BehaveEngineNode";

export interface IHoverInformation {
    callbackHoverIn?: (selectedNodeRef: unknown, controllerIndex: number, firstCommonHoverNodeIndex: number | undefined) => void;
    callbackHoverOut?: (selectedNodeRef: unknown, controllerIndex: number, firstCommonHoverNodeIndex: number | undefined) => void;
}

export interface IRigidBodyTriggerInformation {
    triggerEntered?: (colliderNodeIndex: number, motionNodeIndex: number | undefined) => void;
    triggerExited?: (colliderNodeIndex: number, motionNodeIndex: number | undefined) => void;
}

/**
 * Interface representing the Behave Engine, which provides methods for interacting with a behavioral graph engine.
 */
/** A resolved JSON pointer: its type, mutability and accessors. */
export interface IJsonPtrEntry {
    typeName: string | undefined;
    readOnly: boolean;
    getValue: (path: string) => any;
    setValue: (path: string, value: any) => void;
}

/**
 * Schedules the engine's next tick. The default runs ticks on a timer at the engine fps, independent of rendering.
 * Renderers can tick once per rendered frame instead, after their camera update and before drawing, so graphs that
 * read the camera (e.g. a HUD following activeCamera) are in step with the frame instead of lagging behind it; the
 * engine fps then no longer caps the tick rate (KHR_interactivity: at most one tick per rendered frame).
 */
export interface ITickScheduler {
    schedule: (tick: () => void, delayMs: number) => unknown;
    cancel: (handle: unknown) => void;
}

export const timeoutTickScheduler: ITickScheduler = {
    schedule: (tick, delayMs) => setTimeout(tick, delayMs),
    cancel: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export interface IBehaveEngine {
    get fps():number;
    /** See ITickScheduler; default: timer at the engine fps. */
    tickScheduler: ITickScheduler;
    /**
     * Callback function to process the start of a Behave Engine node.
     * @param node - The Behave Engine node that has started.
     */
    processNodeStarted: (node: BehaveEngineNode) => void;

    /**
     * Callback function to process the addition of a node to the execution queue.
     * @param flow - The flow representing the node being added to the queue.
     */
    processAddingNodeToQueue: (flow: IInteractivityFlow) => void;

    /**
     * Callback function to process the execution of the next node in the queue.
     * @param flow - The flow representing the node being executed.
     */
    processExecutingNextNode: (flow: IInteractivityFlow) => void;

    /**
     * Callback function to output a debug/log message; defaults to the browser console.
     * @param node - The debug/log node that produced the message.
     * @param message - The populated message template.
     * @param severity - The severity configuration value of the node.
     */
    processDebugLog?: (node: BehaveEngineNode, message: string, severity: number) => void;

    /**
     * Register known pointers to be used within the Behave Engine.
     */
    registerKnownPointers: () => void;

    /**
     * Get the parent node index of a given node index.
     * @param nodeIndex - The index of the node whose parent index is to be retrieved.
     * @returns The parent node index, or undefined if the node has no parent.
     */
    getParentNodeIndex: (nodeIndex: number) => number | undefined;

    /**
     * Trigger a hover event on a specified node index and controller index.
     * @param nodeIndex The index of the hovered node. If undefined, it indicates no node is being hovered.
     * @param controllerIndex The index of the controller.
     */
    hoverOn: (nodeIndex: number | undefined, controllerIndex: number) => void;

    /**
     * Trigger a selection event on a specified node index and controller index.
     * @param selectedNodeIndex - The index of the selected node.
     * @param controllerIndex - The index of the controller.
     * @param selectionPoint - The position in world space where the collision happened.
     * @param selectionRayOrigin - The origin of the selection ray.
     */
    select: (selectedNodeIndex: number, controllerIndex: number, selectionPoint: [number, number, number] | undefined, selectionRayOrigin: [number, number, number] | undefined) => void;

    isSlerpPath: (path: string) => boolean;

    /**
     * Register a JSON pointer along with callback functions for getting and setting its value.
     * @param jsonPtr - The JSON pointer string.
     * @param getterCallback - A callback function to get the value at the specified JSON pointer path.
     * @param setterCallback - A callback function to set the value at the specified JSON pointer path.
     * @param typeName -  The type located at this pointer
     */
    registerJsonPointer: (
        jsonPtr: string,
        getterCallback: (path: string) => any,
        setterCallback: (path: string, value: any) => void,
        typeName: string,
        readOnly: boolean
    ) => void;

    /**
     * Returns the full list of registered JSON pointer paths.
     */
    getRegisteredJsonPointers: () => string[];

    /**
     * Resolves a JSON pointer once; the other pointer accessors are shorthands for it.
     * Object models override this single lookup.
     */
    resolveJsonPtr: (jsonPtr: string) => IJsonPtrEntry | undefined;

    /**
     * Checks whether a JSON pointer can be resolved by the active object model.
     */
    isValidJsonPtr: (jsonPtr: string) => boolean;

    /**
     * Checks whether a JSON pointer is read-only in the active object model.
     */
    isReadOnly: (jsonPtr: string) => boolean;

    /**
     * Register a Behave Engine node type along with its corresponding class.
     * @param type - The type of the Behave Engine node.
     * @param behaveEngineNode - The class representing the Behave Engine node.
     */
    registerBehaveEngineNode: (type: string, behaveEngineNode: typeof BehaveEngineNode) => void

    /**
     * Animate a property over time using specified values.
     * @param path - The property path to be animated.
     * @param easingParameters - Easing type and the easing type specific parameters to preform the easing function
     * @param callback - A callback function to be executed after the animation is complete.
     */
    animateCubicBezier: (
        path: string,
        p1: number[],
        p2: number[],
        initialValue: any,
        targetValue: any,
        duration: number,
        valueType: string,
        callback: () => void
    ) => void;

    /**
     * Clear all custom event listeners.
     */
    clearCustomEventListeners: () => void;

    /**
     * Add a custom event listener with a specified name and callback function.
     * @param name - The name of the custom event.
     * @param behaveNode - The Behave Engine node that will be triggered when the custom event is triggered.
     */
    addCustomEventListener: (name: string, func: (event: CustomEvent) => void) => void;

    /**
     * Load a Behave graph into the Behave Engine.
     * @param behaveGraph - The Behave graph to be loaded.
     * @param runGraph - Whether to start executing the event queue immediately after loading the graph. Default is true.
     */
    loadBehaveGraph: (behaveGraph: any, runGraph?: boolean) => void;

    /**
     * Pause the event queue processing.
     */
    pauseEventQueue: () => void;

    dispose: () => void;

    /**
     * Start/Resume the event queue processing.
     */
    playEventQueue: () => void;

    /**
     * Executes the engine for one tick. Can be used for manual/renderer controlled stepping.
     */
    executeEventQueueTick: () => void;

    /**
     * Receive runtime errors that stopped the self-scheduled event loop (errors during the
     * initial load are thrown from loadBehaveGraph instead). Optional: a viewer diagnostics hook,
     * runtimes that drive their own loop or report errors otherwise may omit it.
     */
    setExecutionErrorListener?: (listener: ((error: unknown) => void) | undefined) => void;

    /**
     * Emit a custom event with a specified name and values.
     * @param name - The name of the custom event to emit.
     * @param params - The values to be passed to the custom event callback functions.
     */
    dispatchCustomEvent: (name: string, vals: Record<string, any>) => void;

    /**
     * Set the value of a specified path.
     * @param path - The path to set the value for.
     * @param targetValue - The value to set at the specified path.
     */
    setPathValue: (path: string, targetValue: any) => void;

    /**
     * Retrieves the value associated with a specific path.
     *
     * @param {string} path - The path to the desired value.
     * @returns {any} The value found at the specified path.
     */
    getPathValue: (path: string) => any;

    /**
     * Retrieves the type name associated with a specific path.
     *
     * @param {string} path - The path to the desired type name.
     * @returns {any} The type name found at the specified path.
     */
    getPathTypeName: (path: string) => any;

    /**
     * Clears the cache used for value evaluations.
     */
    clearValueEvaluationCache: () => void;

    setPointerInterpolationCallback: (path: string, action: IInterpolateAction) => void;
    clearPointerInterpolation: (path: string) => void;

    setVariableInterpolationCallback: (variable: number, action: IInterpolateAction) => void;
    clearVariableInterpolation: (variable: number) => void;

    getWorld: () => any;

    getEventList: () => IEventQueueItem[];
    clearEventList: () => void;
    addEvent: (event: IEventQueueItem) => void;

    // Animations:
    stopAnimation: (animationIndex: number) => void;
    stopAnimationAt:  (animationIndex: number, stopTime: number , callback: () => void) => void;
    startAnimation: (animationIndex: number, startTime: number, endTime: number, speed: number,  callback: () => void) => void;

    // Physics:
    applyImpulseToRigidBody: (nodeIndex: number, linearImpulse: [number, number, number], angularImpulse: [number, number, number]) => void;
    applyPointImpulseToRigidBody: (nodeIndex: number, impulse: [number, number, number], position: [number, number, number]) => void;
    rayCastRigidBodies(rayStart: [number, number, number], rayEnd: [number, number, number], collisionFilterIndex: number): {hitNodeIndex: number, hitFraction: number | undefined, hitNormal: [number, number, number] | undefined};
    rigidBodyTriggerEntered(nodeIndex: number, colliderNodeIndex: number, motionNodeIndex: number | undefined): void;
    rigidBodyTriggerExited(nodeIndex: number, colliderNodeIndex: number, motionNodeIndex: number | undefined): void;
}

export interface IEventQueueItem {
    behaveNode?: BehaveEngineNode,
    func?: () => void,
    inSocketId?: string
}
export interface IEventBus {
    getEventList: () => IEventQueueItem[];
    clearEventList: () => void;
    addEvent: (event: IEventQueueItem) => void;

    addCustomEventListener: (name: string, func: (event: CustomEvent) => void) => void;
    clearCustomEventListeners: () => void;
    dispatchCustomEvent: (name: string, vals: Record<string, any>) => void;
    getCustomEventsNames: () => string[];

    setVariableInterpolationCallback: (variable: number, action: IInterpolateAction) => void;
    getVariableInterpolationCallbacks: () => Record<number, IInterpolateAction>;
    clearVariableInterpolation: (variable: number) => void;

    setPointerInterpolationCallback: (pointer: string, action: IInterpolateAction) => void;
    getPointerInterpolationCallbacks: () => Record<string, IInterpolateAction>;
    clearPointerInterpolation: (pointer: string) => void;
}

export interface IInterpolateAction {
    action: () => void;
}
