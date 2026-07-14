import { BasicBehaveEngine } from "../src/BasicBehaveEngine/BasicBehaveEngine";
import { DOMEventBus } from "../src/BasicBehaveEngine/eventBuses/DOMEventBus";
import { createGlTFObjectModelFromGltf, GlTFObjectModelDecorator } from "../src/objectModel/glTFObjectModel";
import { jest } from "@jest/globals";

describe("GlTFObjectModelDecorator", () => {
    it("resolves only concrete object-model references exposed by the loaded glTF", () => {
        const decorator = createDecorator({
            scene: 0,
            scenes: [{ nodes: [0] }],
            cameras: [{ perspective: { yfov: 1, znear: 0.1 } }],
            nodes: [
                {},
                { camera: 0, children: [2] },
                { mesh: 0 },
            ],
            meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
        });

        expect(decorator.isValidJsonPtr("/nodes/0/camera")).toBe(false);
        expect(decorator.isValidJsonPtr("/nodes/1/camera")).toBe(true);
        expect(decorator.getPathTypeName("/nodes/1/camera")).toBe("ref");
        expect(decorator.getPathValue("/nodes/1/camera")).toEqual(["/cameras/0"]);

        expect(decorator.isValidJsonPtr("/nodes/0/children/0")).toBe(false);
        expect(decorator.isValidJsonPtr("/nodes/1/children/0")).toBe(true);
        expect(decorator.getPathValue("/nodes/1/children/0")).toEqual(["/nodes/2"]);
    });

    it("exposes object-model reference pointers for collections and the default scene", () => {
        const decorator = createDecorator({
            scene: 0,
            scenes: [{ nodes: [0] }],
            nodes: [{ mesh: 0, camera: 0, skin: 0 }],
            meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
            materials: [{}],
            cameras: [{ type: "perspective", perspective: { yfov: 1, znear: 0.1 } }],
            skins: [{ joints: [0] }],
            extensions: {
                KHR_lights_punctual: {
                    lights: [{ type: "point", color: [1, 1, 1], intensity: 1 }],
                },
            },
        });

        expect(decorator.getPathTypeName("/scene")).toBe("ref");
        expect(decorator.getPathValue("/scene")).toEqual(["/scenes/0"]);
        expect(decorator.getPathTypeName("/nodes/0")).toBe("ref");
        expect(decorator.getPathValue("/nodes/0")).toEqual(["/nodes/0"]);
        expect(decorator.getPathValue("/meshes/0")).toEqual(["/meshes/0"]);
        expect(decorator.getPathValue("/meshes/0/primitives/0")).toEqual(["/meshes/0/primitives/0"]);
        expect(decorator.getPathValue("/materials/0")).toEqual(["/materials/0"]);
        expect(decorator.getPathValue("/cameras/0")).toEqual(["/cameras/0"]);
        expect(decorator.getPathValue("/scenes/0")).toEqual(["/scenes/0"]);
        expect(decorator.getPathValue("/skins/0")).toEqual(["/skins/0"]);
        expect(decorator.getPathValue("/extensions/KHR_lights_punctual/lights/0")).toEqual(["/extensions/KHR_lights_punctual/lights/0"]);

        expect(decorator.isValidJsonPtr("/nodes/1")).toBe(false);
        expect(decorator.isValidJsonPtr("/meshes/1")).toBe(false);
    });

    it("uses schema-derived defaults for defaulted glTF properties", () => {
        const decorator = createDecorator({
            materials: [{}],
            nodes: [],
        });

        expect(decorator.getPathValue("/materials/0/alphaCutoff")).toEqual([0.5]);
        decorator.setPathValue("/materials/0/alphaCutoff", [0.25]);
        expect(decorator.getPathValue("/materials/0/alphaCutoff")).toEqual([0.25]);
    });

    it("applies node morph pointers only when the node instantiates a mesh", () => {
        const decorator = createDecorator({
            nodes: [{}, { mesh: 0 }, { mesh: 1 }],
            meshes: [
                { primitives: [{}] },
                { primitives: [{ targets: [{}, {}] }] },
            ],
        });

        expect(decorator.isValidJsonPtr("/nodes/0/weights.length")).toBe(false);
        expect(decorator.getPathValue("/nodes/1/weights.length")).toEqual([0]);
        expect(decorator.getPathValue("/nodes/2/weights.length")).toEqual([2]);
        expect(decorator.getPathValue("/nodes/2/weights/0")).toEqual([0]);
    });

    it("exposes exact animation object refs without normalizing object model paths", () => {
        const decorator = createDecorator({
            animations: [{ channels: [], samplers: [] }],
        });

        expect(decorator.isValidJsonPtr("/animations/0")).toBe(true);
        expect(decorator.getPathTypeName("/animations/0")).toBe("ref");
        expect(decorator.getPathValue("/animations/0")).toEqual(["/animations/0"]);
        expect(decorator.isValidJsonPtr("/animations/0/")).toBe(false);
    });

    it("keeps animations with an infinite end time active", () => {
        jest.useFakeTimers();
        const decorator = createDecorator({
            animations: [{ channels: [], samplers: [] }],
        });
        const completed = jest.fn();

        try {
            decorator.startAnimation(0, 0, Infinity, 1, completed);
            jest.advanceTimersByTime(60_000);

            expect(decorator.getPathValue("/animations/0/extensions/KHR_interactivity/isPlaying")).toEqual([true]);
            expect(completed).not.toHaveBeenCalled();
        } finally {
            decorator.dispose();
            jest.useRealTimers();
        }
    });

    it("registers draft node extension pointers from generated schema metadata", () => {
        const decorator = createDecorator({
            nodes: [{
                extensions: {
                    KHR_node_selectability: {},
                    KHR_node_hoverability: { hoverable: false },
                },
            }],
        });

        expect(decorator.getPathValue("/nodes/0/extensions/KHR_node_selectability/selectable")).toEqual([true]);
        expect(decorator.getPathValue("/nodes/0/extensions/KHR_node_hoverability/hoverable")).toEqual([false]);

        decorator.setPathValue("/nodes/0/extensions/KHR_node_selectability/selectable", [false]);
        expect(decorator.getPathValue("/nodes/0/extensions/KHR_node_selectability/selectable")).toEqual([false]);
    });

    it("registers material pointers from ratified material schemas", () => {
        const decorator = createDecorator({
            materials: [{
                extensions: {
                    KHR_materials_dispersion: {},
                    KHR_materials_clearcoat: {
                        clearcoatNormalTexture: { index: 0 },
                    },
                },
            }],
        });

        expect(decorator.getPathValue("/materials/0/extensions/KHR_materials_dispersion/dispersion")).toEqual([0]);
        expect(decorator.getPathValue("/materials/0/extensions/KHR_materials_clearcoat/clearcoatNormalTexture/scale")).toEqual([1]);
        expect(decorator.isValidJsonPtr("/materials/0/extensions/KHR_materials_clearcoat/clearcoatTexture/texCoord")).toBe(false);

        decorator.setPathValue("/materials/0/extensions/KHR_materials_dispersion/dispersion", [0.25]);
        expect(decorator.getPathValue("/materials/0/extensions/KHR_materials_dispersion/dispersion")).toEqual([0.25]);
    });

    it("exposes read-only activeCamera pointers, NaN without a provided camera", () => {
        const decorator = createDecorator({
            scene: 0,
            scenes: [{ nodes: [0] }],
            cameras: [{ type: "perspective", perspective: { yfov: 1, znear: 0.1 } }],
            nodes: [{ translation: [0, 0, 4], children: [1] }, { camera: 0, translation: [1, 2, 0], rotation: [0, Math.SQRT1_2, 0, Math.SQRT1_2], scale: [2, 2, 2] }],
        });
        const prefix = "/extensions/KHR_interactivity/activeCamera/";

        expect(decorator.isValidJsonPtr(prefix + "position")).toBe(true);
        expect(decorator.isValidJsonPtr(prefix + "orthographic/xmag")).toBe(true);
        expect(decorator.getPathValue(prefix + "rotation")).toEqual([NaN, NaN, NaN, NaN]);
        expect(decorator.getPathValue(prefix + "perspective/yfov")).toEqual([NaN]);

        decorator.setActiveCamera(() => decorator.activeCameraFromNode(1, 2));
        expect(decorator.getPathValue(prefix + "position")).toEqual([1, 2, 4]);
        decorator.getPathValue(prefix + "rotation").forEach((component: number, index: number) => expect(component).toBeCloseTo([0, Math.SQRT1_2, 0, Math.SQRT1_2][index]));
        expect(decorator.getPathValue(prefix + "perspective/aspectRatio")).toEqual([2]);
        expect(decorator.getPathValue(prefix + "perspective/zfar")).toEqual([Infinity]);
        expect(decorator.getPathValue(prefix + "orthographic/znear")).toEqual([NaN]);
    });
});

function createDecorator(gltf: any): GlTFObjectModelDecorator {
    return new GlTFObjectModelDecorator(
        new BasicBehaveEngine(60, new DOMEventBus()),
        createGlTFObjectModelFromGltf(gltf)
    );
}
