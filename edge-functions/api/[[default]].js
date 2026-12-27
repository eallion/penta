import { createApiApp } from '../_lib/app.js';
import { createBindings, executionContext } from '../_lib/bindings.js';

const app = createApiApp(createBindings());

export const onRequest = (context) =>
  app.fetch(context.request, context.env || {}, executionContext(context));
