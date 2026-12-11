import { Box3, Vector3 } from "three";
import { orbitPivotDistance } from "./cameraFraming";

// structural, so it also accepts objects from Needle's bundled three
interface SceneObject {
    isCamera?: boolean;
    children: SceneObject[];
    getWorldPosition(target: Vector3): Vector3;
    getWorldDirection(target: Vector3): Vector3;
}

export interface FileCameraView {
    position: Vector3;
    target: Vector3;
}

/**
 * The view of a file's default camera: the first camera node of the loaded scene, depth-first
 * (glTF has no explicit default; this is what viewers commonly pick). The target is the orbit
 * pivot, so the camera can be moved freely from there.
 */
export function threeFileCameraView(root: unknown): FileCameraView | undefined {
    const findCamera = (object: SceneObject): SceneObject | undefined => {
        if (object.isCamera) return object;
        for (const child of object.children) {
            const found = findCamera(child);
            if (found) return found;
        }
        return undefined;
    };
    const camera = findCamera(root as SceneObject);
    if (!camera) return undefined;

    const box = new Box3().setFromObject(root as never);
    if (box.isEmpty()) return undefined;
    const center = box.getCenter(new Vector3());
    const size = box.getSize(new Vector3());
    const position = camera.getWorldPosition(new Vector3());
    const forward = camera.getWorldDirection(new Vector3());
    const distance = orbitPivotDistance(position, forward, center, Math.max(size.x, size.y, size.z));
    return {
        position,
        target: position.clone().addScaledVector(forward, distance),
    };
}
