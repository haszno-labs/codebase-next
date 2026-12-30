#!/usr/bin/env node
import { run } from '../src/cli.mjs'

// `codebase-next | head` closes the pipe early: that is not an error.
process.stdout.on('error', (error) => { if (error.code !== 'EPIPE') throw error })

// Loaded only when something is measured.
const measure = async (options) => (await import('../src/index.mjs')).measure(options)
process.exitCode = await run(process.argv.slice(2), { measure })
