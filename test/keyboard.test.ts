import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  SLASH_COMMANDS,
  getMatchingSlashCommands,
  isTypingSlashCommand,
  resolveCtrlCAction,
  resolveSlashTabCompletion,
} from '../src/tui/utils/keyboard.js';

describe('resolveCtrlCAction', () => {
  it('closes an open modal before checking panel focus or composer input', () => {
    assert.equal(
      resolveCtrlCAction({
        hasModal: true,
        focus: 'sidebar',
        composerValue: 'draft',
        ctrlCPending: true,
      }),
      'close_modal',
    );
  });

  it('jumps to composer when another panel is focused', () => {
    assert.equal(
      resolveCtrlCAction({
        hasModal: false,
        focus: 'sidebar',
        composerValue: 'draft',
        ctrlCPending: false,
      }),
      'focus_composer',
    );
    assert.equal(
      resolveCtrlCAction({
        hasModal: false,
        focus: 'chat',
        composerValue: '',
        ctrlCPending: false,
      }),
      'focus_composer',
    );
  });

  it('clears typed composer text before arming exit', () => {
    assert.equal(
      resolveCtrlCAction({
        hasModal: false,
        focus: 'composer',
        composerValue: 'hello',
        ctrlCPending: false,
      }),
      'clear_composer',
    );
  });

  it('cancels active generation before focusing composer, clearing input, or exiting', () => {
    assert.equal(
      resolveCtrlCAction({
        hasModal: false,
        isStreaming: true,
        focus: 'composer',
        composerValue: '',
        ctrlCPending: true,
      }),
      'cancel_generation',
    );
    assert.equal(
      resolveCtrlCAction({
        hasModal: false,
        isStreaming: true,
        focus: 'chat',
        composerValue: 'queued draft',
        ctrlCPending: false,
      }),
      'cancel_generation',
    );
    assert.equal(
      resolveCtrlCAction({
        hasModal: true,
        isStreaming: true,
        focus: 'composer',
        composerValue: '',
        ctrlCPending: false,
      }),
      'close_modal',
    );
  });

  it('requires two Ctrl+C presses on an empty focused composer to exit', () => {
    assert.equal(
      resolveCtrlCAction({
        hasModal: false,
        focus: 'composer',
        composerValue: '',
        ctrlCPending: false,
      }),
      'arm_exit',
    );
    assert.equal(
      resolveCtrlCAction({
        hasModal: false,
        focus: 'composer',
        composerValue: '',
        ctrlCPending: true,
      }),
      'exit',
    );
  });
});

describe('slash command autocomplete', () => {
  it('detects active slash command typing only before arguments', () => {
    assert.equal(isTypingSlashCommand('/'), true);
    assert.equal(isTypingSlashCommand('/mo'), true);
    assert.equal(isTypingSlashCommand('/model'), true);
    assert.equal(isTypingSlashCommand('/model '), false);
    assert.equal(isTypingSlashCommand('/model gpt-4'), false);
    assert.equal(isTypingSlashCommand('hello'), false);
    assert.deepEqual(getMatchingSlashCommands('/model '), []);
  });

  it('autocompletes a unique prefix', () => {
    const res = resolveSlashTabCompletion('/mo', null);
    assert.ok(res);
    assert.equal(res.nextValue, '/model');
    assert.deepEqual(res.nextState, {
      seed: '/mo',
      matches: ['/model'],
      index: 0,
    });
  });

  it('cycles forward and backward across multiple matching commands', () => {
    const first = resolveSlashTabCompletion('/m', null);
    assert.ok(first);
    assert.equal(first.nextValue, '/model');

    const second = resolveSlashTabCompletion(first.nextValue, first.nextState);
    assert.ok(second);
    assert.equal(second.nextValue, '/memories');

    const third = resolveSlashTabCompletion(second.nextValue, second.nextState);
    assert.ok(third);
    assert.equal(third.nextValue, '/mcp');

    const wrapped = resolveSlashTabCompletion(third.nextValue, third.nextState);
    assert.ok(wrapped);
    assert.equal(wrapped.nextValue, '/model');

    const reverse = resolveSlashTabCompletion(wrapped.nextValue, wrapped.nextState, true);
    assert.ok(reverse);
    assert.equal(reverse.nextValue, '/mcp');
  });

  it('cycles from bare slash and keeps unknown slash prefixes in composer', () => {
    const first = resolveSlashTabCompletion('/', null);
    assert.ok(first);
    assert.equal(first.nextValue, SLASH_COMMANDS[0]);
    assert.equal(first.nextState?.matches.length, SLASH_COMMANDS.length);

    const unknown = resolveSlashTabCompletion('/does-not-exist', null);
    assert.deepEqual(unknown, { nextValue: '/does-not-exist', nextState: null });

    assert.equal(resolveSlashTabCompletion('/model arg', null), null);
    assert.equal(resolveSlashTabCompletion('plain text', null), null);

    const tempMatch = resolveSlashTabCompletion('/te', null);
    assert.equal(tempMatch?.nextValue, '/temp');
  });
});
