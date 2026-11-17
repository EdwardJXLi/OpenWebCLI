import React, { useState } from 'react';
import { Box, Text, useInput } from 'ink';
import type { ToolInteractionRequest, ToolInteractionResponse } from '../../../api/types.js';
import { renderMarkdownLines } from '../../utils/markdown.js';
import { TextInput } from '../TextInput.js';
import { ModalFrame } from './ModalFrame.js';

export interface ToolInteractionModalProps {
  request: ToolInteractionRequest;
  width: number;
  height: number;
  onRespond: (response: ToolInteractionResponse) => void;
}

export function ToolInteractionModal({ request, width, height, onRespond }: ToolInteractionModalProps): React.JSX.Element {
  const [questionIndex, setQuestionIndex] = useState(0);
  const [optionIndex, setOptionIndex] = useState(0);
  const [text, setText] = useState('');
  const [answers, setAnswers] = useState<Record<string, unknown>>({});
  const [scroll, setScroll] = useState(0);
  const question = request.questions?.[questionIndex];
  const options = question?.options ?? [];
  const allowsText = options.length === 0 || question?.allow_other !== false;
  const writing = options.length === 0 || optionIndex === options.length;
  const questionCount = request.questions?.length ?? 0;
  const innerWidth = Math.max(12, width - 4);
  const rowsAvailable = Math.max(1, height - 8 - (writing && question ? 1 : 0));
  const details = request.kind === 'approval'
    ? `\`\`\`json\n${JSON.stringify(request.arguments, null, 2) ?? ''}\n\`\`\``
    : question?.question ?? 'The tool did not supply a question.';
  const lines = renderMarkdownLines(details, innerWidth).map((line) => line.text);
  const optionRows: number[] = [];
  options.forEach((option, index) => {
    optionRows.push(lines.length);
    const label = `${optionIndex === index ? '❯' : ' '} ${index + 1}. ${option.label}${option.description ? `: ${option.description}` : ''}`;
    lines.push(...renderMarkdownLines(label, innerWidth).map((line) => line.text));
  });
  if (options.length > 0 && allowsText) {
    optionRows.push(lines.length);
    lines.push(`${writing ? '❯' : ' '} Write an answer`);
  }
  const start = Math.max(0, Math.min(scroll, lines.length - rowsAvailable));
  const selectOption = (index: number) => {
    setOptionIndex(index);
    const row = optionRows[index] ?? 0;
    setScroll((current) => row < current ? row : row >= current + rowsAvailable ? row - rowsAvailable + 1 : current);
  };

  const answerQuestion = (value?: string) => {
    if (!question) return;
    const option = options[optionIndex];
    if (writing && !(value ?? text).trim()) return;
    const answer = writing
      ? { type: 'other', text: value ?? text }
      : { type: 'option', option_index: optionIndex, label: option!.label, description: option!.description ?? '' };
    const nextAnswers = { ...answers, [question.id]: answer };
    if (questionIndex + 1 === questionCount) {
      onRespond({ action: 'answer', answers: nextAnswers });
    } else {
      setAnswers(nextAnswers);
      setQuestionIndex(questionIndex + 1);
      setOptionIndex(0);
      setText('');
      setScroll(0);
    }
  };

  useInput((input, key) => {
    if (key.eventType === 'release') return;
    if (key.escape) { onRespond({ action: 'reject' }); return; }
    if (key.ctrl || key.meta || key.super) return;
    if (key.pageUp || key.pageDown) {
      setScroll((current) => Math.max(0, Math.min(lines.length - rowsAvailable, current + (key.pageUp ? -rowsAvailable : rowsAvailable))));
      return;
    }
    if (request.kind === 'approval') {
      if (input.toLowerCase() === 'y') onRespond({ action: 'approve' });
      else if (input.toLowerCase() === 'n') onRespond({ action: 'reject' });
      else if (key.upArrow) setScroll((current) => Math.max(0, current - 1));
      else if (key.downArrow) setScroll((current) => Math.min(Math.max(0, lines.length - rowsAvailable), current + 1));
      return;
    }
    const lastOption = options.length - (allowsText ? 0 : 1);
    if (key.tab && options.length > 0) selectOption(writing ? 0 : allowsText ? options.length : (optionIndex + 1) % options.length);
    else if (key.upArrow) selectOption(Math.max(0, optionIndex - 1));
    else if (key.downArrow) selectOption(Math.min(lastOption, optionIndex + 1));
    else if (key.return && !writing) answerQuestion();
  });

  return (
    <ModalFrame
      title={request.kind === 'approval' ? `Approve ${request.name}?` : question?.header ?? request.name}
      subtitle={questionCount > 1 ? `${questionIndex + 1}/${questionCount}` : undefined}
      footer={request.kind === 'approval' ? 'y: approve  n/Esc: reject  ↑↓/PgUp/PgDn: scroll' : 'Enter: answer  Tab/↑↓: choose  PgUp/PgDn: scroll  Esc: cancel'}
      width={width}
      height={height}
    >
      {lines.slice(start, start + rowsAvailable).map((line, index) => (
        <Box key={index} height={1} flexShrink={0}><Text wrap="truncate-end">{line || ' '}</Text></Box>
      ))}
      {request.kind === 'question' && writing && question && (
        <Box height={1} flexShrink={0} width={innerWidth}>
          <TextInput value={text} onChange={setText} onSubmit={answerQuestion} focus maxWidth={innerWidth} placeholder="Answer" />
        </Box>
      )}
    </ModalFrame>
  );
}
