'use strict';

/**
 * 의존성 없는 아주 작은 테스트 도구.
 * test()로 등록하고 페이지 끝에서 runTests()를 부르면 순서대로 실행해 결과를 화면에 쓴다.
 */
const registeredTests = [];

function test(name, fn) {
  registeredTests.push({ name, fn });
}

function assert(condition, message = 'assertion failed') {
  if (!condition) throw new Error(message);
}

function assertEqual(actual, expected, message = '') {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${message ? `${message}: ` : ''}expected ${e}, got ${a}`);
}

/** 테스트마다 겹치지 않는 DB 이름. */
const uniq = () => `t-${Math.random().toString(36).slice(2)}`;

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function runTests() {
  const list = document.getElementById('results');
  let pass = 0;
  let fail = 0;
  for (const { name, fn } of registeredTests) {
    try {
      await fn();
      pass += 1;
    } catch (error) {
      fail += 1;
      const item = document.createElement('li');
      item.className = 'fail';
      item.textContent = `${name}: ${(error && error.message) || error}`;
      list.append(item);
    }
  }
  document.getElementById('summary').textContent = `PASS ${pass} FAIL ${fail}`;
}
