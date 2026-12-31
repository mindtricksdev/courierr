import { test } from 'node:test';
import assert from 'node:assert/strict';
import { size, duration, ago } from '../src/format.mjs';
import { seasonsText, took } from '../src/text.mjs';

const MB = 1048576;
const GB = 1024 * MB;
const TB = 1024 * GB;
const MIN = 60;
const H = 3600;
const D = 86400;

test('sizes: whole MB under a gigabyte, one decimal only when it is not .0 and under 100', () => {
  assert.equal(size(0), '0 MB');
  assert.equal(size(undefined), '0 MB');
  assert.equal(size(1000), 'under 1 MB');
  assert.equal(size(850 * MB), '850 MB');
  assert.equal(size(999 * MB), '999 MB');
  assert.equal(size(999.6 * MB), '1 GB', '1000 MB reads a unit up');
  assert.equal(size(GB), '1 GB');
  assert.equal(size(4.2 * GB), '4.2 GB');
  assert.equal(size(12 * GB), '12 GB');
  assert.equal(size(12.04 * GB), '12 GB');
  assert.equal(size(99.4 * GB), '99.4 GB');
  assert.equal(size(99.96 * GB), '100 GB');
  assert.equal(size(250.7 * GB), '251 GB');
  assert.equal(size(1.25 * TB), '1.3 TB');
  assert.equal(size(1000 * GB), '1 TB');
});

test('durations: the natural unit', () => {
  assert.equal(duration(0), 'under a minute');
  assert.equal(duration(59), 'under a minute');
  assert.equal(duration(60), '1 minute');
  assert.equal(duration(42 * MIN), '42 minutes');
  assert.equal(duration(H - 1), '1 hour');
  assert.equal(duration(2 * H + 5 * MIN), '2 hours 5 minutes');
  assert.equal(duration(23 * H), '23 hours');
  assert.equal(duration(D), '1 day');
  assert.equal(duration(3 * D + 4 * H), '3 days');
  assert.equal(duration(13 * D), '13 days');
  assert.equal(duration(14 * D), '2 weeks');
  assert.equal(duration(55 * D), '8 weeks');
  assert.equal(duration(60 * D), '2 months');
  assert.equal(duration(341 * D), '11 months');
  assert.equal(duration(367 * D), 'a year');
  assert.equal(duration(730 * D), '2 years');
});

test('ago, and how long a request took', () => {
  assert.equal(ago(3 * MIN), '3 minutes ago');
  assert.equal(ago(10), 'under a minute ago');
  assert.equal(took(0), 'unknown');
  assert.equal(took(5100), '1 hour 25 minutes');
});

test('seasons, by their numbers', () => {
  assert.equal(seasonsText([2]), 'season 2');
  assert.equal(seasonsText([10, 2, 1]), 'seasons 1, 2 and 10');
  assert.equal(seasonsText([0]), 'Specials');
  assert.equal(seasonsText([0, 1]), 'season 1 and Specials');
  assert.equal(seasonsText([1, 2], ['S03E04']), 'seasons 1, 2 and S03E04');
});
