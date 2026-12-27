import { createImageApp } from '../_lib/images.js';
import { createBindings, executionContext } from '../_lib/bindings.js';

const app = createImageApp(createBindings());

export const onRequest = (context) =>
  app.fetch(context.request, context.env || {}, executionContext(context));
