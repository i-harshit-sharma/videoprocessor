'use client';

import { useState, useRef, useEffect } from 'react';
import Hls from 'hls.js';

export default function Home() {
  const [videoUrl, setVideoUrl] = useState('');
  const [status, setStatus] = useState<'idle' | 'processing' | 'success' | 'error'>('idle');
  const [message, setMessage] = useState('');
  const [playlistUrl, setPlaylistUrl] = useState('');
  const [progress, setProgress] = useState(0);
  const [activeVideoId, setActiveVideoId] = useState<string | null>(null);
  const [levels, setLevels] = useState<any[]>([]);
  const [currentLevel, setCurrentLevel] = useState<number>(-1);
  const videoRef = useRef<HTMLVideoElement>(null);
  const hlsRef = useRef<Hls | null>(null);

  useEffect(() => {
    // Check if there's an active video ID in localStorage
    const savedVideoId = localStorage.getItem('activeVideoId');
    if (savedVideoId) {
      setActiveVideoId(savedVideoId);
      setStatus('processing');
    }
  }, []);

  useEffect(() => {
    let interval: NodeJS.Timeout;

    if (activeVideoId && status === 'processing') {
      const pollStatus = async () => {
        try {
          const res = await fetch(`/api/process/status?videoId=${activeVideoId}`);
          if (res.ok) {
            const data = await res.json();

            if (data.status === 'starting' || data.status === 'processing') {
              setMessage(data.message);
              setProgress(data.progress || 0);
            } else if (data.status === 'success') {
              setStatus('success');
              setMessage(data.message);
              setPlaylistUrl(data.playlistUrl);
              setProgress(100);
              localStorage.removeItem('activeVideoId');
              setActiveVideoId(null);
            } else if (data.status === 'error') {
              setStatus('error');
              setMessage(data.error);
              localStorage.removeItem('activeVideoId');
              setActiveVideoId(null);
            }
          } else if (res.status === 404) {
            setStatus('error');
            setMessage('Video stream not found or has been deleted.');
            localStorage.removeItem('activeVideoId');
            setActiveVideoId(null);
          } else {
            setStatus('error');
            setMessage('Failed to fetch status.');
            localStorage.removeItem('activeVideoId');
            setActiveVideoId(null);
          }
        } catch (err) {
          console.error('Error polling status:', err);
        }
      };

      // Poll every 2 seconds
      interval = setInterval(pollStatus, 2000);
      pollStatus(); // Initial call
    }

    return () => {
      if (interval) clearInterval(interval);
    };
  }, [activeVideoId, status]);

  useEffect(() => {
    if (playlistUrl && videoRef.current) {
      if (Hls.isSupported()) {
        const hls = new Hls();
        hlsRef.current = hls;
        hls.loadSource(playlistUrl);
        hls.attachMedia(videoRef.current);

        hls.on(Hls.Events.MANIFEST_PARSED, (event, data) => {
          setLevels(data.levels);
        });

        hls.on(Hls.Events.LEVEL_SWITCHED, (event, data) => {
          setCurrentLevel(data.level);
        });
      } else if (videoRef.current.canPlayType('application/vnd.apple.mpegurl')) {
        // Fallback for native HLS support (like Safari)
        videoRef.current.src = playlistUrl;
      }
    }

    return () => {
      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }
    };
  }, [playlistUrl]);

  const handleProcess = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!videoUrl) return;

    setStatus('processing');
    setMessage('Connecting to server...');
    setPlaylistUrl('');
    setProgress(0);

    try {
      const response = await fetch('/api/process', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ videoUrl }),
      });

      if (!response.ok) {
        const errorData = await response.json();
        throw new Error(errorData.error || 'Failed to start processing');
      }

      const data = await response.json();
      if (data.videoId) {
        setActiveVideoId(data.videoId);
        localStorage.setItem('activeVideoId', data.videoId);
        setMessage('Processing started in background...');
      }
    } catch (error: any) {
      setStatus('error');
      setMessage(error.message || 'An unexpected error occurred');
    }
  };

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-50 flex flex-col items-center py-20 px-4 sm:px-6 lg:px-8">
      <div className="max-w-3xl w-full space-y-8">
        <div className="text-center">
          <h1 className="text-4xl font-extrabold tracking-tight text-white sm:text-5xl">
            R2 Video Processor
          </h1>
          <p className="mt-4 text-xl text-zinc-400">
            Convert any public video URL into HLS streams with 5-second chunks.
          </p>
        </div>

        <form onSubmit={handleProcess} className="mt-8 space-y-6 bg-zinc-900 border border-zinc-800 rounded-2xl p-8 shadow-xl">
          <div className="space-y-4">
            <div>
              <label htmlFor="video-url" className="block text-sm font-medium text-zinc-300">
                R2 Bucket Public Video URL
              </label>
              <div className="mt-2">
                <input
                  id="video-url"
                  name="videoUrl"
                  type="url"
                  required
                  placeholder="https://pub-....r2.dev/video.mp4"
                  value={videoUrl}
                  onChange={(e) => setVideoUrl(e.target.value)}
                  className="appearance-none block w-full px-4 py-3 border border-zinc-700 rounded-xl bg-zinc-800 text-white placeholder-zinc-500 focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 transition-colors sm:text-sm"
                />
              </div>
            </div>

          </div>

          <div>
            <button
              type="submit"
              disabled={status === 'processing' || !videoUrl}
              className="w-full flex justify-center py-3 px-4 border border-transparent rounded-xl shadow-sm text-sm font-bold text-white bg-indigo-600 hover:bg-indigo-700 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-indigo-500 disabled:opacity-50 disabled:cursor-not-allowed tracking-wide transition-all"
            >
              {status === 'processing' ? 'Processing...' : 'Process Video'}
            </button>
          </div>
        </form>

        {status !== 'idle' && (
          <div className={`mt-8 p-6 rounded-xl border ${status === 'processing' ? 'bg-indigo-900/40 border-indigo-800' : status === 'success' ? 'bg-emerald-900/40 border-emerald-800' : 'bg-red-900/40 border-red-800'}`}>
            <div className="flex items-center space-x-3">
              {status === 'processing' && (
                <svg className="animate-spin h-5 w-5 text-indigo-500" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
                  <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                  <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
                </svg>
              )}
              {status === 'success' && (
                <svg className="h-5 w-5 text-emerald-500" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
                </svg>
              )}
              {status === 'error' && (
                <svg className="h-5 w-5 text-red-500" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                </svg>
              )}
              <h3 className={`text-lg font-medium ${status === 'processing' ? 'text-indigo-400' : status === 'success' ? 'text-emerald-400' : 'text-red-400'}`}>
                {status === 'processing' ? 'Generating HLS streams in background...' : status === 'success' ? 'Success!' : 'Error'}
              </h3>
            </div>

            <p className="mt-2 text-sm text-zinc-300">
              {message}
            </p>

            {status === 'processing' && progress > 0 && (
              <div className="mt-4 w-full bg-zinc-900/50 rounded-full h-2.5 overflow-hidden border border-zinc-800">
                <div
                  className="bg-indigo-500 h-2.5 rounded-full transition-all duration-300 ease-out"
                  style={{ width: `${progress}%` }}
                ></div>
              </div>
            )}

            {playlistUrl && (
              <div className="mt-6 flex flex-col gap-4">
                <div className="p-4 bg-zinc-950 rounded-lg border border-zinc-800">
                  <p className="text-sm font-medium text-zinc-400 mb-2">HLS Master Playlist URL:</p>
                  <code className="text-emerald-400 text-sm break-all">{playlistUrl}</code>
                </div>

                <div className="mt-4 rounded-xl overflow-hidden bg-black border border-zinc-800 shadow-2xl">
                  <video
                    ref={videoRef}
                    controls
                    className="w-full aspect-video"
                    poster="/next.svg"
                  ></video>
                </div>

                {levels.length > 0 && (
                  <div className="flex flex-wrap items-center gap-2 mt-2">
                    <span className="text-sm font-medium text-zinc-400">Quality:</span>
                    <button
                      onClick={() => { if (hlsRef.current) { hlsRef.current.currentLevel = -1; hlsRef.current.loadLevel = -1; } setCurrentLevel(-1); }}
                      className={`px-3 py-1.5 text-sm rounded-lg font-medium transition-colors ${currentLevel === -1 ? 'bg-indigo-600 text-white' : 'bg-zinc-800 text-zinc-300 hover:bg-zinc-700 border border-zinc-700'}`}
                    >
                      Auto
                    </button>
                    {levels.map((level, index) => (
                      <button
                        key={index}
                        onClick={() => { if (hlsRef.current) { hlsRef.current.currentLevel = index; hlsRef.current.loadLevel = index; } setCurrentLevel(index); }}
                        className={`px-3 py-1.5 text-sm rounded-lg font-medium transition-colors ${currentLevel === index ? 'bg-indigo-600 text-white' : 'bg-zinc-800 text-zinc-300 hover:bg-zinc-700 border border-zinc-700'}`}
                      >
                        {level.height}p
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
