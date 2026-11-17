import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCompletionFeatures,
  buildCompletionParams,
  createTemporaryChatId,
  filterToolIds,
  isTemporaryChatAllowed,
  isTemporaryChatEnforced,
  isTemporaryChatId,
  parseDefaultModels,
  resolveDefaultModelId,
  resolveModelDefaults,
} from '../src/api/modelDefaults.js';
import type { FolderItem, OpenWebUIModel, SessionUser } from '../src/api/types.js';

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

describe('modelDefaults availability', () => {
  const model: OpenWebUIModel = {
    id: 'chat-model',
    name: 'Chat Model',
    info: {
      meta: {
        capabilities: { code_interpreter: false },
      },
      params: { function_calling: 'native' },
    },
  };

  it('honors server-wide web search and gates features by server, model, and permissions', () => {
    const resolved = resolveModelDefaults({
      model,
      serverConfig: {
        features: {
          enable_web_search: true,
          enable_code_interpreter: true,
          enable_image_generation: false,
          enable_memories: true,
          enable_tools: true,
          enable_tool_servers: true,
        },
      },
      userSettings: {
        ui: { webSearch: 'always', memory: true, tools: ['local_tool', 'server:0'] },
      },
      user: {
        id: 'u1',
        email: 'user@example.com',
        name: 'User',
        role: 'user',
        permissions: {
          features: {
            web_search: true,
            code_interpreter: true,
            image_generation: true,
            memory: true,
          },
        },
      },
      tools: [
        { id: 'local_tool', name: 'Local' },
        { id: 'server:0', name: 'Server' },
      ],
    });

    assert.equal(resolved.features.web_search, true);
    assert.equal(resolved.features.code_interpreter, false);
    assert.equal(resolved.features.image_generation, false);
    assert.equal(resolved.features.memory, true);
    assert.deepEqual(resolved.toolIds, ['local_tool', 'server:0']);
  });

  it('blocks features disabled by the server and drops unavailable tools', () => {
    const unavailable = resolveModelDefaults({
      model,
      serverConfig: { features: { enable_web_search: false, enable_tools: false } },
      userSettings: { ui: { webSearch: 'always' } },
    });
    assert.equal(unavailable.features.web_search, false);

    const forwarded = buildCompletionFeatures(
      { web_search: true, code_interpreter: true },
      model,
      {
        serverConfig: { features: { enable_web_search: false, enable_code_interpreter: true } },
      },
    );
    assert.equal(forwarded.web_search, false);
    assert.equal(forwarded.code_interpreter, false);

    assert.deepEqual(
      filterToolIds(['local_tool', 'server:0', 'server:mcp:docs', 'local_tool'], {
        serverConfig: { features: { enable_tools: true, enable_tool_servers: false } },
        tools: [
          { id: 'local_tool', name: 'Local' },
          { id: 'server:0', name: 'Server' },
          { id: 'server:mcp:docs', name: 'MCP', authenticated: false },
        ],
      }),
      ['local_tool'],
    );
  });

  it('falls back to the model function calling mode instead of sending default', () => {
    assert.equal(
      buildCompletionParams({ function_calling: 'default' }, null, model).function_calling,
      'native',
    );
    assert.equal(
      buildCompletionParams(
        { function_calling: 'default' },
        null,
        { ...model, info: { ...model.info, params: { function_calling: 'default' } } },
      )?.function_calling,
      undefined,
    );
  });
});

describe('resolveDefaultModelId', () => {
  const models: OpenWebUIModel[] = [
    { id: 'hidden-model', name: 'Hidden', info: { meta: { hidden: true } } },
    { id: 'general-first', name: 'General First' },
    { id: 'server-default', name: 'Server Default' },
    { id: 'user-default', name: 'User Default' },
    { id: 'folder-default', name: 'Folder Default' },
  ];

  it('parses server default_models from comma-separated strings or arrays', () => {
    assert.deepEqual(parseDefaultModels(' model-a, ,model-b '), ['model-a', 'model-b']);
    assert.deepEqual(parseDefaultModels([' model-c ', '']), ['model-c']);
    assert.deepEqual(parseDefaultModels(null), []);
  });

  it('prefers folder model_ids, then user settings, then server default_models, then fallback', () => {
    const folder: FolderItem = {
      id: 'f1',
      name: 'Work',
      data: { model_ids: ['missing-model', 'folder-default'] },
    };

    assert.equal(
      resolveDefaultModelId({
        folder,
        userSettings: { ui: { models: ['user-default'] } },
        serverConfig: { default_models: 'server-default' },
        models,
        fallbackModelId: 'general-first',
      }),
      'folder-default',
    );

    assert.equal(
      resolveDefaultModelId({
        folder: { id: 'f2', name: 'Empty Folder', data: { model_ids: ['missing-model'] } },
        userSettings: { ui: { models: ['user-default'] } },
        serverConfig: { default_models: 'server-default' },
        models,
        fallbackModelId: 'general-first',
      }),
      'user-default',
    );

    assert.equal(
      resolveDefaultModelId({
        userSettings: { ui: { models: ['hidden-model'] } },
        serverConfig: { default_models: 'missing, server-default' },
        models,
        fallbackModelId: 'general-first',
      }),
      'server-default',
    );

    assert.equal(
      resolveDefaultModelId({
        serverConfig: { default_models: '' },
        models,
        fallbackModelId: 'general-first',
      }),
      'general-first',
    );

    assert.equal(
      resolveDefaultModelId({
        models,
      }),
      'general-first',
    );

    assert.equal(
      resolveDefaultModelId({
        explicitModelId: 'custom-override',
        folder,
        userSettings: { ui: { models: ['user-default'] } },
        serverConfig: { default_models: 'server-default' },
        models,
      }),
      'custom-override',
    );
  });
});

describe('temporary chat permissions and IDs', () => {
  const baseUser: SessionUser = {
    id: 'u1',
    email: 'user@example.com',
    name: 'User',
    role: 'user',
  };

  it('allows admins even when temporary=false and never enforces temporary mode on admins', () => {
    const admin: SessionUser = {
      ...baseUser,
      role: 'admin',
      permissions: { chat: { temporary: false, temporary_enforced: true } },
    };
    assert.equal(isTemporaryChatAllowed(admin), true);
    assert.equal(isTemporaryChatEnforced(admin), false);
  });

  it('enforces and restricts temporary chat based on non-admin user permissions', () => {
    assert.equal(isTemporaryChatAllowed(baseUser), true);
    assert.equal(isTemporaryChatEnforced(baseUser), false);

    const disabled: SessionUser = {
      ...baseUser,
      permissions: { chat: { temporary: false, temporary_enforced: true } },
    };
    assert.equal(isTemporaryChatAllowed(disabled), false);
    assert.equal(isTemporaryChatEnforced(disabled), false);

    const enforced: SessionUser = {
      ...baseUser,
      permissions: { chat: { temporary: true, temporary_enforced: true } },
    };
    assert.equal(isTemporaryChatAllowed(enforced), true);
    assert.equal(isTemporaryChatEnforced(enforced), true);
  });

  it('creates and recognizes temporary chat IDs', () => {
    const id = createTemporaryChatId('sid-123');
    assert.match(id, /^temporary:sid-123:[0-9a-f-]+$/i);
    assert.equal(isTemporaryChatId(id), true);
    assert.equal(isTemporaryChatId('local:abc'), true);
    assert.equal(isTemporaryChatId('regular-chat-uuid'), false);
    assert.equal(isTemporaryChatId(undefined), false);
  });
});
