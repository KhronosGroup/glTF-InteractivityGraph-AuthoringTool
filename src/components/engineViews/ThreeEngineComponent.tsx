import React, { useContext, useEffect, useRef, useState } from "react";
import { Button, Container, Modal } from "react-bootstrap";
import {
    AmbientLight,
    Box3,
    Color,
    DirectionalLight,
    PerspectiveCamera,
    Scene,
    SRGBColorSpace,
    Vector3,
    WebGLRenderer,
} from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { IInteractivityGraph } from "../../BasicBehaveEngine/types/InteractivityGraph";
import { InteractivityGraphContext } from "../../InteractivityGraphContext";
import { buildGltfObjectModel } from "../../authoring/gltfObjectModel";
import { attachPointerEventLogging, SendCustomEventPanel } from "../../authoring/CustomEventControls";
import { buildNormalizedTemplateSet } from "../../authoring/pointerCatalogue";
import { computeExecutionDiagnostics, computeExtensionDiagnostics } from "../../diagnostics";
import { omitEmptyGraphArrays } from "../../authoring/executableGraph";
import { registerGLTFInteractivity } from "../../integrations/GLTFInteractivityPlugin";
import { trackEvent } from "../../utils/analytics";
import { getInteractivityRuntime, type InteractivityRuntime } from "../../integrations/InteractivityRuntime";
import { useDevicePixelRatio } from "../../hooks/useDevicePixelRatio";
import { useFullscreen } from "../../hooks/useFullscreen";
import { useModelFileDrop } from "../../hooks/useModelFileDrop";
import { IconPlay, IconSendEvent } from "../toolbarIcons";
import { ViewportControls } from "./ViewportControls";
import { loadSelectedModelGraph } from "./modelGraphExecution";
import { createThreeLoader, disposeThreeLoadedModel, resolveEmbeddedGraph, ThreeLoadedModel } from "./threeLoadedModel";
import { downloadInteractiveModel, ModelExportFormat, ModelSource } from "./modelExport";
import { findModelEntry, ModelFileEntry } from "./modelFiles";
import { useModelSourceUrl } from "./modelSourceUrl";
import { ModelDropOverlay, ModelFileControls } from "./ModelFileControls";
import { MODEL_VIEW_Z_DIRECTION } from "./cameraFraming";
import { threeFileCameraView } from "./threeDefaultCamera";

/** upper bound for the device-pixel render scale, as in the Babylon view */
const MAX_RENDER_SCALE = 2;

enum ThreeEngineModal {
    CUSTOM_EVENT = "CUSTOM_EVENT",
    NONE = "NONE",
}

interface ThreeEngineComponentProps {
    modelUrl?: string | null;
}

export const ThreeEngineComponent: React.FC<ThreeEngineComponentProps> = ({ modelUrl }) => {
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const viewportRef = useRef<HTMLDivElement | null>(null);
    const rendererRef = useRef<WebGLRenderer | null>(null);
    const loaderRef = useRef<ReturnType<typeof createThreeLoader> | null>(null);
    const sceneRef = useRef<Scene | null>(null);
    const cameraRef = useRef<PerspectiveCamera | null>(null);
    const controlsRef = useRef<OrbitControls | null>(null);
    const loadedModelRef = useRef<ThreeLoadedModel | null>(null);
    const runtimeRef = useRef<InteractivityRuntime | null>(null);
    const sourceRef = useRef<ModelSource | null>(null);
    const sourceUrl = useModelSourceUrl();
    const animationFrameRef = useRef<number | null>(null);
    const loadTokenRef = useRef(0);
    const [modelName, setModelName] = useState<string | null>(null);
    const [graphRunning, setGraphRunning] = useState(false);
    const [openModal, setOpenModal] = useState(ThreeEngineModal.NONE);
    const devicePixelRatio = useDevicePixelRatio();
    const viewportFullscreen = useFullscreen(viewportRef);

    const {
        clearGraphDirty,
        getExecutableGraph,
        loadGraphFromJson,
        registerPlayHandler,
        setDiagnosticsForCategory,
        setGltfObjectModel,
        setSupportedPointerTemplates,
    } = useContext(InteractivityGraphContext);

    const disposeLoadedModel = (): void => {
        runtimeRef.current?.dispose();
        runtimeRef.current = null;
        if (loadedModelRef.current) {
            sceneRef.current?.remove(loadedModelRef.current.scene);
            disposeThreeLoadedModel(loadedModelRef.current);
            loadedModelRef.current = null;
        }
    };

    const frameModel = (model = loadedModelRef.current): void => {
        if (!model || !cameraRef.current || !controlsRef.current) {
            return;
        }
        const box = new Box3().setFromObject(model.scene);
        if (box.isEmpty()) {
            return;
        }
        const center = box.getCenter(new Vector3());
        const size = box.getSize(new Vector3());
        const maxDimension = Math.max(size.x, size.y, size.z, 0.01);
        const distance = (maxDimension / Math.tan(cameraRef.current.fov * Math.PI / 360)) * 0.75;
        cameraRef.current.position.set(
            center.x,
            center.y + maxDimension * 0.4,
            center.z + distance * MODEL_VIEW_Z_DIRECTION,
        );
        cameraRef.current.near = Math.max(distance / 1000, 0.001);
        cameraRef.current.far = Math.max(distance * 100, 1000);
        cameraRef.current.updateProjectionMatrix();
        controlsRef.current.target.copy(center);
        controlsRef.current.update();
    };

    // open a model as its author framed it, when it carries a camera; orbiting stays free
    const frameLoadedModel = (model: ThreeLoadedModel): void => {
        frameModel(model);
        const camera = cameraRef.current;
        const controls = controlsRef.current;
        const view = threeFileCameraView(model.scene);
        if (!view || !camera || !controls) return;
        camera.position.copy(view.position);
        controls.target.copy(view.target);
        controls.update();
    };

    const loadSource = async (
        source: ModelSource,
        authoredGraph: IInteractivityGraph,
        replaceAuthoringGraph: boolean,
    ): Promise<void> => {
        const scene = sceneRef.current;
        const camera = cameraRef.current;
        const canvas = canvasRef.current;
        const loader = loaderRef.current;
        if (!scene || !camera || !canvas || !loader) {
            return;
        }

        const loadToken = ++loadTokenRef.current;
        setGraphRunning(false);
        disposeLoadedModel();

        try {
            const gltf = await loader.loadAsync(await sourceUrl(source));
            const runtime = getInteractivityRuntime(gltf);
            if (!runtime) throw new Error("GLTFInteractivityPlugin did not attach a runtime");
            const model = runtime.model;
            if (loadToken !== loadTokenRef.current) {
                runtime.dispose();
                disposeThreeLoadedModel(model);
                return;
            }

            loadedModelRef.current = model;
            scene.add(model.scene);
            frameLoadedModel(model);
            sourceRef.current = source;
            setModelName(source.kind === "files" ? source.model.file.name : source.url.split("/").pop() ?? "model.glb");

            const embedded = resolveEmbeddedGraph(model.gltf);
            setDiagnosticsForCategory(
                "extension",
                computeExtensionDiagnostics(model.gltf.extensionsUsed, model.gltf.extensionsRequired, embedded.error),
            );
            setDiagnosticsForCategory("execution", []);
            setGltfObjectModel(buildGltfObjectModel(model.gltf));

            const decorator = runtime.decorator;
            decorator.setCamera(camera);
            decorator.attachPointerEvents(canvas);
            attachPointerEventLogging(decorator);
            runtimeRef.current = runtime;
            setSupportedPointerTemplates(buildNormalizedTemplateSet(decorator.getRegisteredJsonPointers()));

            await loadSelectedModelGraph({
                authoredGraph: omitEmptyGraphArrays(authoredGraph),
                embeddedGraph: embedded.graph,
                replaceAuthoringGraph,
                loadGraphFromJson,
                loadBehaveGraph: (graph) => {
                    try {
                        decorator.loadBehaveGraph(graph);
                    } catch (error) {
                        setDiagnosticsForCategory("execution", computeExecutionDiagnostics(error));
                        throw error;
                    }
                },
            });
            setGraphRunning(true);
            clearGraphDirty();
        } catch (error) {
            console.error("Error loading model in Three engine", error);
        }
    };

    const play = (): void => {
        trackEvent('scene_play', { engine: 'three' });
        if (sourceRef.current) {
            void loadSource(sourceRef.current, getExecutableGraph(), false);
        }
    };

    // a .glb, or a .gltf with its .bin/textures among the other files (selected or dropped)
    const selectModelFiles = (entries: ModelFileEntry[]): void => {
        const model = findModelEntry(entries);
        if (model === undefined) {
            console.warn("No .glb or .gltf among the selected files", entries.map((entry) => entry.path));
            return;
        }
        const source: ModelSource = { kind: "files", model, entries };
        sourceRef.current = source;
        void loadSource(source, getExecutableGraph(), true);
    };
    const draggingFiles = useModelFileDrop(selectModelFiles);

    // whichever model the viewport shows gets the graph embedded — samples loaded by URL included,
    // not only local uploads (see ModelSource)
    const exportModel = async (format: ModelExportFormat): Promise<void> => {
        const source = sourceRef.current;
        if (source === null) {
            console.warn("No model loaded to export");
            return;
        }
        try {
            trackEvent('graph_exported', { engine: 'three' });
            await downloadInteractiveModel(source, getExecutableGraph(), format);
        } catch (error) {
            console.error("Failed to export model:", error);
            window.alert(`Export failed: ${error instanceof Error ? error.message : error}`);
        }
    };
    const playRef = useRef(play);
    playRef.current = play;

    useEffect(() => {
        const canvas = canvasRef.current;
        if (!canvas) {
            return;
        }
        const renderer = new WebGLRenderer({ canvas, antialias: true, alpha: false });
        renderer.outputColorSpace = SRGBColorSpace;
        rendererRef.current = renderer;
        const loader = createThreeLoader(renderer);
        const unregisterInteractivity = registerGLTFInteractivity(loader, {
            autoStart: false,
            initializeWithoutExtension: true,
            validateExtension: false,
        });
        loaderRef.current = loader;

        const scene = new Scene();
        scene.background = new Color(0xffffff);
        scene.add(new AmbientLight(0xffffff, 1.5));
        const keyLight = new DirectionalLight(0xffffff, 2.5);
        keyLight.position.set(3, 5, 4);
        scene.add(keyLight);
        sceneRef.current = scene;

        const camera = new PerspectiveCamera(45, 1, 0.01, 1000);
        camera.position.set(0, 1, 4);
        cameraRef.current = camera;
        const controls = new OrbitControls(camera, canvas);
        controls.enableDamping = true;
        controlsRef.current = controls;

        const resize = (): void => {
            const width = Math.max(1, canvas.clientWidth);
            const height = Math.max(1, canvas.clientHeight);
            renderer.setSize(width, height, false);
            camera.aspect = width / height;
            camera.updateProjectionMatrix();
        };
        const resizeObserver = new ResizeObserver(resize);
        resizeObserver.observe(canvas);
        resize();

        const render = (): void => {
            controls.update();
            // tick the graph after the camera update and before drawing, so camera-following content is in step
            runtimeRef.current?.frame();
            renderer.render(scene, camera);
            animationFrameRef.current = requestAnimationFrame(render);
        };
        render();

        const blockWheelPropagation = (event: WheelEvent): void => event.stopPropagation();
        canvas.addEventListener("wheel", blockWheelPropagation);

        return () => {
            loadTokenRef.current += 1;
            canvas.removeEventListener("wheel", blockWheelPropagation);
            resizeObserver.disconnect();
            if (animationFrameRef.current !== null) {
                cancelAnimationFrame(animationFrameRef.current);
            }
            disposeLoadedModel();
            controls.dispose();
            renderer.dispose();
            unregisterInteractivity();
            loaderRef.current = null;
            setSupportedPointerTemplates(null);
        };
    }, []);

    // follow the display's pixel ratio (capped) so the viewport stays sharp when the window moves
    // to a monitor with a different scale factor
    useEffect(() => {
        const renderer = rendererRef.current;
        const canvas = canvasRef.current;
        if (!renderer || !canvas) { return; }
        renderer.setPixelRatio(Math.min(devicePixelRatio, MAX_RENDER_SCALE));
        renderer.setSize(Math.max(1, canvas.clientWidth), Math.max(1, canvas.clientHeight), false);
    }, [devicePixelRatio]);

    useEffect(() => {
        registerPlayHandler(() => playRef.current());
        return () => registerPlayHandler(null);
    }, []);

    useEffect(() => {
        if (modelUrl && rendererRef.current) {
            const source: ModelSource = { kind: "url", url: modelUrl };
            sourceRef.current = source;
            void loadSource(source, getExecutableGraph(), true);
        }
    }, [modelUrl]);

    return (
        <div className={"panel"}>
            <div className={"panel__toolbar"}>
                <button type="button" className="panel__toolbar-btn" onClick={play} disabled={!modelName}>
                    <IconPlay/>
                    Play
                </button>

                <button type="button" className="panel__toolbar-btn" onClick={() => setOpenModal(ThreeEngineModal.CUSTOM_EVENT)} disabled={!graphRunning}>
                    <IconSendEvent/>
                    Send Custom Event
                </button>

                <ModelFileControls
                    hasModel={!!modelName}
                    inputTestId={"three-engine-file-input"}
                    downloadTestId={"three-download-toggle"}
                    onSelectFiles={selectModelFiles}
                    onExport={(format) => void exportModel(format)}
                />

            </div>

            <ModelDropOverlay visible={draggingFiles}/>

            <div
                ref={viewportRef}
                className={`panel__body viewport-pane${viewportFullscreen.fallback ? " viewport-pane--fullscreen-fallback" : ""}`}
            >
                <canvas ref={canvasRef} style={{ width: "100%", flex: 1, minHeight: 0 }} data-testid="three-engine-canvas"/>
                <ViewportControls
                    onFitView={() => frameModel()}
                    fitDisabled={!modelName}
                    fitTestId={"three-frame-btn"}
                    isFullscreen={viewportFullscreen.isFullscreen}
                    onToggleFullscreen={() => void viewportFullscreen.toggle()}
                    fullscreenTestId={"three-fullscreen-btn"}
                />
            </div>

            <Modal size="lg" show={openModal === ThreeEngineModal.CUSTOM_EVENT} onHide={() => setOpenModal(ThreeEngineModal.NONE)}>
                <Container style={{ padding: 16 }}>
                    <h3>Send Custom Event</h3>
                    <SendCustomEventPanel graph={getExecutableGraph()}/>
                    <hr style={{ borderTop: "1px solid #777", margin: "16px 0" }}/>
                    <Button variant="outline-secondary" style={{ width: "100%" }} onClick={() => setOpenModal(ThreeEngineModal.NONE)}>Close</Button>
                </Container>
            </Modal>
        </div>
    );
};
