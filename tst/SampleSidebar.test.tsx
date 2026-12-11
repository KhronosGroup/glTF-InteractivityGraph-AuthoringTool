import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { jest } from "@jest/globals";
import {
    buildSampleUrl,
    filterInteractivitySamples,
    orderSampleModels,
    resolveSampleVariant,
    Sample,
    SampleSidebar,
} from "../src/components/SampleSidebar";

const showcase: Sample = {
    label: "Bow Shooting",
    name: "BowShooting",
    variants: {
        "glTF-Binary": "BowShooting.glb",
        glTF: "BowShooting.gltf",
    },
};

const testAsset: Sample = {
    label: "Pointer Get",
    name: "pointer/get",
    variants: {
        "glTF-Binary": "get.glb",
        "test-Json": "get.json",
    },
};

describe("SampleSidebar variants", () => {
    const originalFetch = globalThis.fetch;
    const originalAssetsUrl = process.env.REACT_APP_KHR_INTERACTIVITY_SAMPLE_ASSETS_URL;

    beforeEach(() => {
        Object.defineProperty(window, "matchMedia", {
            configurable: true,
            value: jest.fn((query: string) => ({
                matches: false,
                media: query,
                onchange: null,
                addListener: jest.fn(),
                removeListener: jest.fn(),
                addEventListener: jest.fn(),
                removeEventListener: jest.fn(),
                dispatchEvent: jest.fn(),
            })),
        });
    });

    afterEach(() => {
        jest.restoreAllMocks();
        if (originalAssetsUrl === undefined) {
            delete process.env.REACT_APP_KHR_INTERACTIVITY_SAMPLE_ASSETS_URL;
        } else {
            process.env.REACT_APP_KHR_INTERACTIVITY_SAMPLE_ASSETS_URL = originalAssetsUrl;
        }
        if (originalFetch) {
            Object.defineProperty(globalThis, "fetch", { configurable: true, value: originalFetch });
        } else {
            Reflect.deleteProperty(globalThis, "fetch");
        }
    });

    it("builds URLs for JSON glTF variants and falls back for GLB-only assets", () => {
        expect(resolveSampleVariant(showcase, "glTF")).toBe("glTF");
        expect(buildSampleUrl(showcase, false, "glTF")).toBe(
            "https://raw.githubusercontent.com/KhronosGroup/glTF-Test-Assets-Interactivity/main/Models/BowShooting/glTF/BowShooting.gltf",
        );
        expect(resolveSampleVariant(testAsset, "glTF")).toBe("glTF-Binary");
    });

    it("prioritizes showcase samples while preserving the order of the rest", () => {
        const names = [
            "Calculator",
            "Flocking",
            "ConstructionSite",
            "SnailRace",
            "PhysicsMath",
            "TrafficLight",
            "BowShooting",
            "WhackAMole",
            "Sundial",
            "Ghost",
        ];
        const samples = names.map((name): Sample => ({ label: name, name, variants: {} }));

        expect(orderSampleModels(samples).map(({ name }) => name)).toEqual([
            "WhackAMole",
            "BowShooting",
            "TrafficLight",
            "PhysicsMath",
            "SnailRace",
            "Sundial",
            "Flocking",
            "Calculator",
            "ConstructionSite",
            "Ghost",
        ]);
    });

    it("loads the selected JSON glTF variant from the sidebar", async () => {
        process.env.REACT_APP_KHR_INTERACTIVITY_SAMPLE_ASSETS_URL =
            "https://raw.githubusercontent.com/needle-tools/glTF-Test-Assets-Interactivity/fix/manual-fixes";
        const fetchMock = mockCatalogs({
            "glTF-Test-Assets-Interactivity/fix/manual-fixes/Models/model-index.json": [showcase],
            "test-index.json": [testAsset],
            "mathtests-index.json": [],
            "glTF-Sample-Assets/main/Models/model-index.json": [],
        });
        Object.defineProperty(globalThis, "fetch", { configurable: true, value: fetchMock });
        const onSelectModel = jest.fn();
        render(<SampleSidebar onSelectModel={onSelectModel} />);

        fireEvent.click(screen.getByRole("button", { name: /open samples and tests/i }));
        fireEvent.click(screen.getByLabelText("Test Assets"));
        await screen.findByText("Bow Shooting");
        fireEvent.click(screen.getByLabelText("glTF"));
        fireEvent.click(screen.getByText("Bow Shooting"));

        expect(fetchMock).toHaveBeenCalledWith(
            "https://raw.githubusercontent.com/needle-tools/glTF-Test-Assets-Interactivity/fix/manual-fixes/Models/model-index.json",
        );
        await waitFor(() => expect(onSelectModel).toHaveBeenCalledWith(
            "https://raw.githubusercontent.com/needle-tools/glTF-Test-Assets-Interactivity/fix/manual-fixes/Models/BowShooting/glTF/BowShooting.gltf",
        ));
    });

    it("keeps only glTF-Sample-Assets models tagged interactivity", () => {
        const tagged = (name: string, tags: string[]): Sample => ({ label: name, name, tags, variants: {} });
        const samples = [tagged("Duck", ["core"]), tagged("Calculator", ["showcase", "Interactivity"]), tagged("Untagged", [])];
        expect(filterInteractivitySamples(samples).map(({ name }) => name)).toEqual(["Calculator"]);
    });

    it("lists only tagged glTF-Sample-Assets models under Samples, the rest under Test Assets", async () => {
        const calculator: Sample = { label: "Calculator", name: "Calculator", tags: ["interactivity"], variants: { "glTF-Binary": "Calculator.glb" } };
        Object.defineProperty(globalThis, "fetch", { configurable: true, value: mockCatalogs({
            "glTF-Test-Assets-Interactivity/main/Models/model-index.json": [showcase],
            "test-index.json": [testAsset],
            "mathtests-index.json": [],
            "glTF-Sample-Assets/main/Models/model-index.json": [calculator],
        }) });
        render(<SampleSidebar onSelectModel={jest.fn()} />);

        fireEvent.click(screen.getByRole("button", { name: /open samples and tests/i }));
        await screen.findByText("Calculator");
        expect(screen.queryByText("Bow Shooting")).toBeNull();
        expect(screen.queryByText("Pointer Get")).toBeNull();

        fireEvent.click(screen.getByLabelText("Test Assets"));
        expect(screen.getByText("Bow Shooting")).toBeTruthy();
        expect(screen.getByText("Pointer Get")).toBeTruthy();
        expect(screen.queryByText("Calculator")).toBeNull();
    });

    it("lists tagged glTF-Sample-Assets models and loads them from that repository", async () => {
        const calculator: Sample = { label: "Calculator", name: "Calculator", tags: ["interactivity"], variants: { "glTF-Binary": "Calculator.glb" } };
        const fetchMock = mockCatalogs({
            "glTF-Test-Assets-Interactivity/main/Models/model-index.json": [showcase],
            "test-index.json": [],
            "mathtests-index.json": [],
            "glTF-Sample-Assets/main/Models/model-index.json": [calculator, { label: "Duck", name: "Duck", tags: ["core"], variants: {} }],
        });
        Object.defineProperty(globalThis, "fetch", { configurable: true, value: fetchMock });
        const onSelectModel = jest.fn();
        render(<SampleSidebar onSelectModel={onSelectModel} />);

        fireEvent.click(screen.getByRole("button", { name: /open samples and tests/i }));
        fireEvent.click(await screen.findByText("Calculator"));

        expect(screen.queryByText("Duck")).toBeNull();
        expect(onSelectModel).toHaveBeenCalledWith(
            "https://raw.githubusercontent.com/KhronosGroup/glTF-Sample-Assets/main/Models/Calculator/glTF-Binary/Calculator.glb",
        );
    });
});

// answers each catalog request by the first key its URL ends with
function mockCatalogs(catalogs: Record<string, unknown>) {
    return jest.fn<typeof fetch>(async (input) => {
        const url = String(input);
        const key = Object.keys(catalogs).find((suffix) => url.endsWith(suffix));
        if (key === undefined) throw new Error(`unexpected fetch ${url}`);
        return mockResponse(catalogs[key]);
    });
}

function mockResponse(value: unknown): Response {
    return {
        ok: true,
        status: 200,
        json: async () => value,
    } as Response;
}
