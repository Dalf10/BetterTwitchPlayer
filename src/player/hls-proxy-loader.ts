import Hls, {
  type LoaderCallbacks,
  type LoaderConfiguration,
  type LoaderContext,
  type LoaderOnSuccess,
} from 'hls.js';
import { toProxiedMediaUrl } from '../platform/bridge';

// Keep the CDN base URL for relative segment paths in hls.js.
export function wrapProxiedCallbacks<T extends LoaderContext>(
  callbacks: LoaderCallbacks<T>,
  originalUrl: string,
  onSuccessHandler: LoaderOnSuccess<T>
): LoaderCallbacks<T> {
  const wrapped: LoaderCallbacks<T> = {
    ...callbacks,
    onSuccess: (response, stats, ctx, networkDetails) => {
      ctx.url = originalUrl;
      response.url = originalUrl;
      onSuccessHandler(response, stats, ctx, networkDetails);
    },
  };
  if (typeof callbacks.onError === 'function') {
    const origOnError = callbacks.onError;
    wrapped.onError = (error, ctx, networkDetails, stats) => {
      ctx.url = originalUrl;
      origOnError(error, ctx, networkDetails, stats);
    };
  }
  if (typeof callbacks.onTimeout === 'function') {
    const origOnTimeout = callbacks.onTimeout;
    wrapped.onTimeout = (stats, ctx, networkDetails) => {
      ctx.url = originalUrl;
      origOnTimeout(stats, ctx, networkDetails);
    };
  }
  if (typeof callbacks.onAbort === 'function') {
    const origOnAbort = callbacks.onAbort;
    wrapped.onAbort = (stats, ctx, networkDetails) => {
      ctx.url = originalUrl;
      origOnAbort(stats, ctx, networkDetails);
    };
  }
  if (typeof callbacks.onProgress === 'function') {
    const origOnProgress = callbacks.onProgress;
    wrapped.onProgress = (stats, ctx, data, networkDetails) => {
      origOnProgress(stats, { ...ctx, url: originalUrl }, data, networkDetails);
    };
  }
  return wrapped;
}

export function createMediaProxyLoader() {
  return class MediaProxyLoader extends Hls.DefaultConfig.loader {
    override load(
      context: LoaderContext,
      config: LoaderConfiguration,
      callbacks: LoaderCallbacks<LoaderContext>
    ): void {
      const originalUrl = context.url;
      const url = toProxiedMediaUrl(originalUrl);
      if (url === originalUrl) {
        super.load(context, config, callbacks);
        return;
      }
      super.load(
        { ...context, url },
        config,
        wrapProxiedCallbacks(callbacks, originalUrl, callbacks.onSuccess)
      );
    }
  };
}
