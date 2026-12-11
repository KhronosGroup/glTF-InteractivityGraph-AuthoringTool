import React, { useState, useEffect } from 'react';
import { Button, ButtonGroup, ListGroup, Offcanvas, ToggleButton } from 'react-bootstrap';

export type SampleVariant = 'glTF-Binary' | 'glTF';

const SAMPLE_VARIANTS: ReadonlyArray<{ key: SampleVariant; label: string }> = [
  { key: 'glTF-Binary', label: 'GLB' },
  { key: 'glTF', label: 'glTF' },
];
const SAMPLE_CATEGORIES: ReadonlyArray<{ key: 'samples' | 'tests'; label: string }> = [
  { key: 'samples', label: 'Samples' },
  { key: 'tests', label: 'Test Assets' },
];
const DEFAULT_REPO_URL = 'https://raw.githubusercontent.com/KhronosGroup/glTF-Test-Assets-Interactivity/main/';
// the general Khronos sample catalog; only its entries tagged INTERACTIVITY_TAG are listed
const GLTF_SAMPLE_ASSETS_URL = 'https://raw.githubusercontent.com/KhronosGroup/glTF-Sample-Assets/main/';
const INTERACTIVITY_TAG = 'interactivity';
const SAMPLE_BASE_PATH = 'Models/';
const TEST_BASE_PATH = 'Tests/Interactivity/';
const PRIORITIZED_SAMPLE_NAMES = [
  'WhackAMole',
  'BowShooting',
  'TrafficLight',
  'PhysicsMath',
  'SnailRace',
  'Sundial',
  'Flocking',
] as const;

export function getSampleAssetsBaseUrl(): string {
  const configuredUrl = process.env.REACT_APP_KHR_INTERACTIVITY_SAMPLE_ASSETS_URL?.trim();
  const baseUrl = configuredUrl || DEFAULT_REPO_URL;
  return baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
}

export function getGltfSampleAssetsBaseUrl(): string {
  const baseUrl = process.env.REACT_APP_GLTF_SAMPLE_ASSETS_URL?.trim() || GLTF_SAMPLE_ASSETS_URL;
  return baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
}

/**
 * Represents a single sample model from the repository
 */
export interface Sample {
  label: string;
  name: string;
  description?: string;
  screenshot?: string;
  tags?: string[];
  variants: {
    [key: string]: string;
  };
}

export function orderSampleModels(samples: readonly Sample[]): Sample[] {
  const priority = new Map<string, number>(
    PRIORITIZED_SAMPLE_NAMES.map((name, index) => [name, index]),
  );
  return samples
    .map((sample, originalIndex) => ({ sample, originalIndex }))
    .sort((left, right) => {
      const leftPriority = priority.get(left.sample.name) ?? Number.MAX_SAFE_INTEGER;
      const rightPriority = priority.get(right.sample.name) ?? Number.MAX_SAFE_INTEGER;
      return leftPriority - rightPriority || left.originalIndex - right.originalIndex;
    })
    .map(({ sample }) => sample);
}

// a sample model and the repository it loads from
export interface SampleEntry {
  model: Sample;
  repoUrl: string;
}

export function filterInteractivitySamples(samples: readonly Sample[]): Sample[] {
  return samples.filter((sample) => sample.tags?.some((tag) => tag.toLowerCase() === INTERACTIVITY_TAG));
}

/**
 * Props for the SampleSidebar component
 */
interface SampleSidebarProps {
  onSelectModel: (url: string) => void;
}

/**
 * Sidebar component for loading example models from the glTF-Test-Assets-Interactivity repository
 * 
 * This component provides a side drawer that loads and displays available sample models.
 * When a model is selected, it calls the onSelectModel callback with the model URL.
 */
export const SampleSidebar: React.FC<SampleSidebarProps> = ({ onSelectModel }) => {
  const baseRepoUrl = getSampleAssetsBaseUrl();
  const gltfSamplesUrl = getGltfSampleAssetsBaseUrl();
  // State to manage the sidebar visibility, data, loading state, and errors
  const [show, setShow] = useState(false);
  const [sampleModels, setSampleModels] = useState<Sample[]>([]);
  const [testModels, setTestModels] = useState<Sample[]>([]);
  const [mathTestModels, setMathTestModels] = useState<Sample[]>([]);
  // null until the glTF-Sample-Assets catalog has been fetched (or failed)
  const [gltfSampleModels, setGltfSampleModels] = useState<Sample[] | null>(null);
  // Samples: glTF-Sample-Assets models tagged interactivity. Test Assets: everything of
  // glTF-Test-Assets-Interactivity (its models, tests and math tests).
  const [category, setCategory] = useState<'samples' | 'tests'>('samples');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [debugData, setDebugData] = useState<unknown>(null);
  const [preferredVariant, setPreferredVariant] = useState<SampleVariant>('glTF-Binary');

  const handleClose = () => setShow(false);
  const handleShow = () => setShow(true);

  // Fetch sample data when the sidebar is opened
  const fetchSamples = async () => {
    if (sampleModels.length > 0 && testModels.length > 0) return; // Don't fetch if we already have data
    
    setLoading(true);
    setError(null);
    void fetchGltfSamples();

    try {
      // Fetch sample models
      const sampleResponse = await fetch(
        `${baseRepoUrl}${SAMPLE_BASE_PATH}model-index.json`
      );
      
      if (!sampleResponse.ok) {
        throw new Error(`Failed to fetch samples: ${sampleResponse.status}`);
      }
      
      const sampleData = await sampleResponse.json();
      console.log('Received sample data:', sampleData);
      
      // Fetch test models
      const testResponse = await fetch(
        `${baseRepoUrl}${TEST_BASE_PATH}test-index.json`
      );
      
      if (!testResponse.ok) {
        throw new Error(`Failed to fetch test assets: ${testResponse.status}`);
      }

            // Fetch test models
      const mathTestResponse = await fetch(
        `${baseRepoUrl}${TEST_BASE_PATH}mathtests-index.json`
      );
      
      if (!mathTestResponse.ok) {
        throw new Error(`Failed to fetch test assets: ${mathTestResponse.status}`);
      }


      const testData = await testResponse.json();
      console.log('Received test data:', testData);
      const mathTestData = await mathTestResponse.json();
      console.log('Received math test data:', testData);
      
      setDebugData({ samples: sampleData, tests: testData, mathtests : mathTestData });
      
      // Make sure the data is an array before setting it
      if (Array.isArray(sampleData)) {
        setSampleModels(orderSampleModels(sampleData));
      } else {
        console.error('Received invalid sample data format:', sampleData);
        setSampleModels([]);
      }
      
      if (Array.isArray(testData)) {
        setTestModels(testData);
      } else {
        console.error('Received invalid test data format:', testData);
        setTestModels([]);
      }

      if (Array.isArray(mathTestData)) {
        setMathTestModels(mathTestData);
      } else {
        console.error('Received invalid math test data format:', mathTestData);
        setTestModels([]);
      }

    } catch (err) {
      console.error('Error fetching data:', err);
      setSampleModels([]);
      setTestModels([]);
      setError(err instanceof Error ? err.message : 'Failed to load assets');
    } finally {
      setLoading(false);
    }
  };

  // separate from the lists above: an outage of this catalog must not hide them
  const fetchGltfSamples = async () => {
    try {
      const response = await fetch(`${gltfSamplesUrl}${SAMPLE_BASE_PATH}model-index.json`);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = await response.json();
      setGltfSampleModels(Array.isArray(data) ? orderSampleModels(filterInteractivitySamples(data)) : []);
    } catch (err) {
      console.warn('Failed to fetch the glTF-Sample-Assets catalog:', err);
      setGltfSampleModels([]);
    }
  };

  /**
   * When a sample is selected, construct the full URL and call the onSelectModel callback
   */
  const handleSelectSample = (model: Sample, isTestModel: boolean, repoUrl = baseRepoUrl) => {
    const variant = resolveSampleVariant(model, preferredVariant);
    if (!variant) {
      console.error('Selected model has no loadable glTF variant', model);
      return;
    }

    const modelUrl = buildSampleUrl(model, isTestModel, variant, repoUrl);
    console.log('Loading model:', modelUrl);
    
    onSelectModel(modelUrl);
    handleClose();
  };

  // When the sidebar is opened, fetch the samples
  useEffect(() => {
    if (show) {
      fetchSamples();
    }
  }, [show]);

  return (
    <>
      {/* lives in the app header (see AppHeader), so it flows with the other header controls
          rather than floating over the page */}
      <button
        type="button"
        className="btn-app btn-app--primary"
        onClick={handleShow}
        aria-label="Open samples and tests"
        title="Samples and Tests"
      >
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
          <line x1="3" y1="6" x2="21" y2="6"/><line x1="3" y1="12" x2="21" y2="12"/><line x1="3" y1="18" x2="21" y2="18"/>
        </svg>
        Samples and Tests
      </button>

      <Offcanvas className="sample-sidebar" show={show} onHide={handleClose} placement="end">
        <Offcanvas.Header closeButton>
          <Offcanvas.Title>Samples and Tests</Offcanvas.Title>
        </Offcanvas.Header>
        <Offcanvas.Body>
            <>
          <ButtonGroup className="w-100 mb-2" aria-label="Category">
            {SAMPLE_CATEGORIES.map(({ key, label }) => (
              <ToggleButton
                key={key}
                id={`sample-category-${key}`}
                type="radio"
                name="sample-category"
                value={key}
                variant="outline-primary"
                checked={category === key}
                onChange={() => setCategory(key)}
              >
                {label}
              </ToggleButton>
            ))}
          </ButtonGroup>
          <ButtonGroup size="sm" className="w-100 mb-3" aria-label="Asset format">
            {SAMPLE_VARIANTS.map(({ key, label }) => (
              <ToggleButton
                key={key}
                id={`sample-variant-${key}`}
                type="radio"
                name="sample-variant"
                value={key}
                variant="outline-primary"
                checked={preferredVariant === key}
                onChange={() => setPreferredVariant(key)}
              >
                {label}
              </ToggleButton>
            ))}
          </ButtonGroup>
          {loading && <div>Loading samples...</div>}
          
          {error && (
            <div className="alert alert-danger">
                <>
              <div>{error}</div>
              <div>
                <Button 
                  variant="outline-primary" 
                  size="sm" 
                  className="mt-2" 
                  onClick={fetchSamples}
                >
                  Retry
                </Button>
              </div>
              {debugData && (
                <div className="mt-3">
                  <details>
                    <summary>Debug Data</summary>
                    <pre className="debug-pre">
                      {JSON.stringify(debugData, null, 2)}
                    </pre>
                  </details>
                </div>
              )}
            </>
            </div>
          )}

          {category === 'samples' && gltfSampleModels !== null && (
            <>
              <a href="https://github.com/KhronosGroup/glTF-Sample-Assets" target="_blank">See on GitHub</a>
              {gltfSampleModels.length === 0 ? (
                <div className="text-muted small mt-2">
                  No glTF-Sample-Assets models are tagged "{INTERACTIVITY_TAG}" yet. The interactivity
                  sample models are under Test Assets.
                </div>
              ) : (
                <SampleModelList
                  entries={gltfSampleModels.map((model) => ({ model, repoUrl: gltfSamplesUrl }))}
                  preferredVariant={preferredVariant}
                  onSelect={({ model, repoUrl }) => handleSelectSample(model, false, repoUrl)}
                />
              )}
            </>
          )}

          {category === 'tests' && !loading && !error && sampleModels.length + testModels.length + mathTestModels.length === 0 && (
            <div>No test assets available. Please try again later.</div>
          )}

          {category === 'tests' && (
          <>
          {sampleModels.length > 0 && (
            <>
              <h5 className="mt-3 mb-2">Sample Models</h5>
              <a href="https://github.com/KhronosGroup/glTF-Test-Assets-Interactivity" target="_blank">See on GitHub</a>
              <SampleModelList
                entries={sampleModels.map((model) => ({ model, repoUrl: baseRepoUrl }))}
                preferredVariant={preferredVariant}
                onSelect={({ model }) => handleSelectSample(model, false)}
              />
            </>
          )}

          {testModels.length > 0 && (
            <>
              <h5 className="mt-4 mb-2">Test Assets</h5>
              <a href="https://github.com/KhronosGroup/glTF-Test-Assets-Interactivity/" target="_blank">See on GitHub</a>
              <ListGroup>
                {testModels.map((model, index) => (
                  <ListGroup.Item 
                    key={index}
                    action 
                    onClick={() => handleSelectSample(model, true)}
                    className="d-flex flex-column align-items-start"
                  >
                    <div className="d-flex w-100 justify-content-between">
                      <h6 className="mb-1">{model.label || model.name}</h6>
                      <VariantBadge model={model} preferredVariant={preferredVariant} />
                    </div>
                    {model.tags && Array.isArray(model.tags) && model.tags.length > 0 && (
                      <div className="mt-1">
                        {model.tags.map((tag, tagIndex) => (
                          <span 
                            key={tagIndex} 
                            className="sample-tag"
                          >
                            {tag}
                          </span>
                        ))}
                      </div>
                    )}
                  </ListGroup.Item>
                ))}
              </ListGroup>
            </>
          )}

          
          {mathTestModels.length > 0 && (
            <>
              <h5 className="mt-4 mb-2">Math Test Assets</h5>
              <a href="https://github.com/KhronosGroup/glTF-Test-Assets-Interactivity/" target="_blank">See on GitHub</a>
              <ListGroup>
                {mathTestModels.map((model, index) => (
                  <ListGroup.Item 
                    key={index}
                    action 
                    onClick={() => handleSelectSample(model, true)}
                    className="d-flex flex-column align-items-start"
                  >
                    <div className="d-flex w-100 justify-content-between">
                      <h6 className="mb-1">{model.label || model.name}</h6>
                      <VariantBadge model={model} preferredVariant={preferredVariant} />
                    </div>
                    {model.tags && Array.isArray(model.tags) && model.tags.length > 0 && (
                      <div className="mt-1">
                        {model.tags.map((tag, tagIndex) => (
                          <span 
                            key={tagIndex} 
                            className="sample-tag"
                          >
                            {tag}
                          </span>
                        ))}
                      </div>
                    )}
                  </ListGroup.Item>
                ))}
              </ListGroup>
            </>
          )}
          </>
          )}
          </>
        </Offcanvas.Body>
      </Offcanvas>
    </>
  );
};

export function resolveSampleVariant(model: Sample, preferredVariant: SampleVariant): SampleVariant | undefined {
  if (model.variants?.[preferredVariant]) return preferredVariant;
  return SAMPLE_VARIANTS.find(({ key }) => model.variants?.[key])?.key;
}

export function buildSampleUrl(
  model: Sample,
  isTestModel: boolean,
  variant: SampleVariant,
  baseRepoUrl = getSampleAssetsBaseUrl(),
): string {
  const fileName = model.variants[variant];
  if (!fileName) throw new Error(`${model.name} has no ${variant} variant`);
  const basePath = isTestModel ? TEST_BASE_PATH : SAMPLE_BASE_PATH;
  return `${baseRepoUrl}${basePath}${model.name}/${variant}/${fileName}`;
}

// a catalog list with description, screenshot and tags per model
const SampleModelList: React.FC<{
  entries: SampleEntry[];
  preferredVariant: SampleVariant;
  onSelect: (entry: SampleEntry) => void;
}> = ({ entries, preferredVariant, onSelect }) => (
  <ListGroup>
    {entries.map((entry) => { const { model } = entry; return (
      // keyed by source, not position: the second catalog arriving reorders the list
      <ListGroup.Item
        key={`${entry.repoUrl}${model.name}`}
        action
        onClick={() => onSelect(entry)}
        className="d-flex flex-column align-items-start"
      >
        <div className="d-flex w-100 justify-content-between">
          <h6 className="mb-1">{model.label || model.name}</h6>
          <VariantBadge model={model} preferredVariant={preferredVariant} />
        </div>
        <div>{model.description}</div>
        {model.screenshot && (
          <img
            src={`${entry.repoUrl}${SAMPLE_BASE_PATH}${model.name}/${model.screenshot}`}
            alt={model.label || model.name}
            className="img-fluid mt-2 mb-2"
            style={{ maxWidth: '120px', height: 'auto' }}
          />
        )}
        {model.tags && Array.isArray(model.tags) && model.tags.length > 0 && (
          <div className="mt-1">
            {model.tags.map((tag, tagIndex) => (
              <span key={tagIndex} className="sample-tag">{tag}</span>
            ))}
          </div>
        )}
      </ListGroup.Item>
    ); })}
  </ListGroup>
);

const VariantBadge: React.FC<{ model: Sample; preferredVariant: SampleVariant }> = ({ model, preferredVariant }) => {
  const variant = resolveSampleVariant(model, preferredVariant);
  const label = SAMPLE_VARIANTS.find(({ key }) => key === variant)?.label;
  return label ? <span className="sample-variant-badge">{label}</span> : null;
};
