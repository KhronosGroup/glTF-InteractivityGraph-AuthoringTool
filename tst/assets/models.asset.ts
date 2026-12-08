import { jest } from "@jest/globals";
import { BasicBehaveEngine } from "../../src/BasicBehaveEngine/BasicBehaveEngine";
import { disposeThreeLoadedModel } from "../../src/components/engineViews/threeLoadedModel";
import { BabylonDecorator } from "../../src/decorators/BabylonDecorator";
import { BabylonScene, loadBabylonWorldFromGltf, NullEngine } from "./babylonAssetHarness";
import { loadModelAssetCases } from "./modelAssetHarness";
import { runGraphAndWait, TestEventBus } from "./sampleAssetHarness";
import { loadThreeWorldFromGltf } from "./threeAssetHarness";
import { getInteractivityRuntime } from "../../src/integrations/InteractivityRuntime";

jest.setTimeout(30_000);

const cases = loadModelAssetCases();

describe("KHR_interactivity showcase models - Babylon engine", () => {
    it.each(cases)("$entry.name ($variant)", async (assetCase) => {
        const nullEngine = new NullEngine();
        const scene = new BabylonScene(nullEngine);
        let decorator: BabylonDecorator | undefined;
        try {
            const engine = new BasicBehaveEngine(60, new TestEventBus());
            const world = await loadBabylonWorldFromGltf(assetCase.assetPath, scene);
            decorator = new BabylonDecorator(engine, world, scene);
            const graph = decorator.extractBehaveGraphFromScene();
            if (!graph) throw new Error(`${assetCase.entry.name} (${assetCase.variant}) loader did not expose its embedded graph`);
            await runGraphAndWait(decorator, graph);
        } finally {
            decorator?.dispose();
            scene.dispose();
            nullEngine.dispose();
        }
    });
});

describe("KHR_interactivity showcase models - Three engine", () => {
    it.each(cases)("$entry.name ($variant)", async (assetCase) => {
        const model = await loadThreeWorldFromGltf(assetCase.assetPath, new TestEventBus());
        const runtime = getInteractivityRuntime(model);
        if (!runtime) throw new Error("Three model has no interactivity runtime");
        const decorator = runtime.decorator;
        try {
            if (assetCase.entry.name === "Ghost") {
                expect(model.animations.length).toBeGreaterThan(0);
                expect(model.animations.every((clip) => clip.duration > 0 && clip.tracks.length > 0)).toBe(true);
            }
            const graph = runtime.graph;
            if (!graph) throw new Error(`${assetCase.entry.name} (${assetCase.variant}) loader did not expose its embedded graph`);
            await runGraphAndWait(decorator, graph);
        } finally {
            runtime.dispose();
            disposeThreeLoadedModel(model);
        }
    });
});
