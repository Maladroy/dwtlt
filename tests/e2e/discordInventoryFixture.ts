import { serverQuestionSource } from '../../server/questionBank.ts';

// The inventory integration suite runs the real OAuth callback with a local Discord fixture.
const fetchUpstream = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  if (input === 'https://discord.com/api/oauth2/token') {
    return Response.json({ access_token: init?.body && new URLSearchParams(String(init.body)).get('code') });
  }
  if (input === 'https://discord.com/api/users/@me') {
    const id = new Headers(init?.headers).get('Authorization')?.slice('Bearer '.length);
    return Response.json({ id, username: `Climber ${id?.at(-1)}` });
  }
  return fetchUpstream(input, init);
};

// Make the answer-based unlock deterministic without bypassing question or answer validation.
const getQuestions = serverQuestionSource.getQuestions;
serverQuestionSource.getQuestions = (packs) => {
  const questions = getQuestions(packs);
  return packs.length === 1 && packs[0] === 'tech' ? questions.filter(({ id }) => id === 'operating_systems') : questions;
};