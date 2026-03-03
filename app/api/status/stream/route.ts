import { NextResponse } from 'next/server';
import path from 'path';
import fs from 'fs';

// const ALLOWED_ORIGIN = 'https://your-specific-host.com';
const ALLOWED_ORIGIN = '*';

function setCorsHeadersForStream(headers: Headers) {
  headers.set('Access-Control-Allow-Origin', ALLOWED_ORIGIN);
  headers.set('Access-Control-Allow-Methods', 'GET, OPTIONS');
  headers.set('Content-Type', 'text/event-stream');
  headers.set('Cache-Control', 'no-cache, no-transform');
  headers.set('Connection', 'keep-alive');
}

function corsCheck(request: Request) {
  const origin = request.headers.get('origin');
//   return origin === ALLOWED_ORIGIN;
    return true;
}

export async function OPTIONS() {
  const response = new NextResponse(null, { status: 204 });
  response.headers.set('Access-Control-Allow-Origin', ALLOWED_ORIGIN);
  response.headers.set('Access-Control-Allow-Methods', 'GET, OPTIONS');
  response.headers.set('Access-Control-Allow-Headers', 'Content-Type');
  return response;
}

export async function GET(request: Request) {
  if (!corsCheck(request)) {
    return new NextResponse('Forbidden', { status: 403 });
  }

  const { searchParams } = new URL(request.url);
  const videoId = searchParams.get('videoId');

  if (!videoId) {
    const errorResponse = new NextResponse(JSON.stringify({ error: 'Video ID is required' }), { status: 400 });
    errorResponse.headers.set('Access-Control-Allow-Origin', ALLOWED_ORIGIN);
    return errorResponse;
  }

  const statusFile = path.join(process.cwd(), 'public', 'processed', videoId, 'status.json');

  if (!fs.existsSync(statusFile)) {
    const errorResponse = new NextResponse(JSON.stringify({ error: 'Video not found' }), { status: 404 });
    errorResponse.headers.set('Access-Control-Allow-Origin', ALLOWED_ORIGIN);
    return errorResponse;
  }

  let streamClosed = false;
  
  const stream = new ReadableStream({
    async start(controller) {
      const encoder = new TextEncoder();
      
      const sendStatus = () => {
        try {
          if (fs.existsSync(statusFile)) {
            const rawData = fs.readFileSync(statusFile, 'utf8');
            const statusObj = JSON.parse(rawData);
            const dataLine = JSON.stringify(statusObj);
            controller.enqueue(encoder.encode(`data: ${dataLine}\n\n`));
            
            if (statusObj.status === 'success' || statusObj.status === 'error') {
              // Close the stream if terminal state reached
              if (!streamClosed) {
                 controller.close();
                 streamClosed = true;
                 clearInterval(intervalId);
              }
            }
          } else {
             controller.enqueue(encoder.encode(`data: {"status":"error","message":"Status file missing"}\n\n`));
             if (!streamClosed) {
                controller.close();
                streamClosed = true;
                clearInterval(intervalId);
             }
          }
        } catch (error) {
          console.error("Error reading status:", error);
        }
      };

      // Send initial status immediately
      sendStatus();

      // Poll every 1 second
      const intervalId = setInterval(() => {
        if (!streamClosed) {
           sendStatus();
        }
      }, 1000);

      // Handle client disconnect (abort signal not directly available in standard start() but we can check if stream gets cancelled)
      request.signal.addEventListener('abort', () => {
        clearInterval(intervalId);
        if (!streamClosed) {
          try { controller.close(); } catch (e) {}
          streamClosed = true;
        }
      });
    },
    cancel() {
      streamClosed = true;
    }
  });

  const responseHeaders = new Headers();
  setCorsHeadersForStream(responseHeaders);

  return new NextResponse(stream, { headers: responseHeaders });
}
