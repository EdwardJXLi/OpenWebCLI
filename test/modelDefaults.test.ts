import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCompletionFeatures,
  buildCompletionParams,
  resolveModelDefaults,
} from '../src/api/modelDefaults.js';
import type { OpenWebUIModel } from '../src/api/types.js';

describe('modelDefaults', () => {
  it('applies model defaultFeatureIds, toolIds, filterIds, and capabilities', () => {
    const model: OpenWebUIModel = {
      id: 'agent-1',
      name: 'Research Agent',
      info: {
        meta: {
          defaultFeatureIds: ['web_search', 'code_interpreter', 'image_generation'],
          toolIds: ['server:mcp:docs', 'my_tool'],
          defaultFilterIds: ['filter_a'],
          skillIds: ['skill_1'],
          terminalId: 'open-terminal',
          capabilities: {
            web_search: true,
            code_interpreter: false,
            image_generation: true,
            memory: true,
          },
        },
        params: {
          function_calling: 'native',
        },
      },
    };

    const resolved = resolveModelDefaults({
      model,
      serverConfig: {
        features: {
          enable_web_search: true,
          enable_code_interpreter: true,
          enable_image_generation: false,
          enable_memories: true,
        },
      },
      userSettings: { ui: { memory: true } },
    });

    assert.deepEqual(resolved.features, {
      voice: false,
      web_search: true,
      code_interpreter: false, // blocked by model capability
      image_generation: false, // blocked by server config
      memory: true,
    });
    assert.deepEqual(resolved.toolIds, ['server:mcp:docs', 'my_tool']);
    assert.deepEqual(resolved.filterIds, ['filter_a']);
    assert.deepEqual(resolved.skillIds, ['skill_1']);
    assert.equal(resolved.terminalId, 'open-terminal');

    const forwardedFeatures = buildCompletionFeatures(
      { web_search: true, code_interpreter: true, memory: false },
      model,
    );
    assert.deepEqual(forwardedFeatures, {
      voice: false,
      web_search: true,
      code_interpreter: false,
      image_generation: false,
      memory: false,
    });

    const params = buildCompletionParams(
      { temperature: 0.4 },
      { ui: { params: { top_p: 0.9 } } },
      model,
    );
    assert.deepEqual(params, {
      top_p: 0.9,
      temperature: 0.4,
      function_calling: 'native',
    });
  });
});
