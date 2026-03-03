import { NextResponse } from 'next/server';
import { spawn } from 'child_process';
import path from 'path';
import fs from 'fs';
import { S3Client, PutObjectCommand } from "@aws-sdk/client-s3";

const ALLOWED_ORIGIN = 'https://your-specific-host.com';

function setCorsHeaders(response: NextResponse) {
  response.headers.set('Access-Control-Allow-Origin', ALLOWED_ORIGIN);
  response.headers.set('Access-Control-Allow-Methods', 'POST, OPTIONS');
  response.headers.set('Access-Control-Allow-Headers', 'Content-Type');
  return response;
}

function corsCheck(request: Request) {
  const origin = request.headers.get('origin');
  return origin === ALLOWED_ORIGIN;
}

export async function OPTIONS() {
  const response = new NextResponse(null, { status: 204 });
  return setCorsHeaders(response);
}

export async function POST(request: Request) {
  if (!corsCheck(request)) {
    return new NextResponse('Forbidden', { status: 403 });
  }

  try {
    const { r2Url, videoId } = await request.json();

    if (!r2Url) {
      const resp = NextResponse.json({ error: 'R2 URL is required in the body `{ r2Url: "..." }`' }, { status: 400 });
      return setCorsHeaders(resp);
    }

    console.log(videoId);

    // Basic validation for Cloudflare R2 URL
    const r2UrlRegex = /^https:\/\/.*\.r2\.dev\/.*$/i;
    if (!r2UrlRegex.test(r2Url)) {
      const resp = NextResponse.json({ error: 'Invalid R2 URL format. Must be a valid Cloudflare R2 storage link.' }, { status: 400 });
      return setCorsHeaders(resp);
    }

    // const videoId = Date.now().toString();
    const outputDir = path.join(process.cwd(), 'public', 'processed', videoId);
    const statusFile = path.join(outputDir, 'status.json');

    if (!fs.existsSync(outputDir)) {
      fs.mkdirSync(outputDir, { recursive: true });
    }

    // Initial status
    const initialStatus = {
      status: 'starting',
      message: 'Starting the processing...',
      progress: 0,
      playlistUrl: '',
      error: ''
    };
    fs.writeFileSync(statusFile, JSON.stringify(initialStatus, null, 2));

    let ffmpegArgs: string[] = [];
    
    // Base args
    ffmpegArgs.push(
      '-i', r2Url,
      '-preset', 'veryfast', // use veryfast instead of fast to save memory
      '-threads', '1',       // strict limit on threading
      '-max_muxing_queue_size', '1024', // reduce memory buffering for streams
      '-g', '48', // keyframe interval
      '-sc_threshold', '0',
    );

    let varStreamMap: string[] = [];
    let streamIndex = 0;

    // Audio extraction
    ffmpegArgs.push(
      '-map', '0:a:0?',
      '-c:a', 'aac',
      '-b:a', '128k',
      path.join(outputDir, 'audio.m4a')
    );

    // Thumbnails for different qualities
    ffmpegArgs.push(
      '-map', '0:v:0',
      '-vframes', '1',
      '-s', '640x360',
      path.join(outputDir, 'thumbnail_360p.jpg')
    );

    ffmpegArgs.push(
      '-map', '0:v:0',
      '-vframes', '1',
      '-s', '854x480',
      path.join(outputDir, 'thumbnail_480p.jpg')
    );

    ffmpegArgs.push(
      '-map', '0:v:0',
      '-vframes', '1',
      '-s', '1280x720',
      path.join(outputDir, 'thumbnail_720p.jpg')
    );

    ffmpegArgs.push(
      '-map', '0:v:0', '-map', '0:a:0?',
      `-s:v:${streamIndex}`, '640x360', `-c:v:${streamIndex}`, 'libx264', `-b:v:${streamIndex}`, '800k',
      `-c:a:${streamIndex}`, 'aac', `-b:a:${streamIndex}`, '96k'
    );
    varStreamMap.push(`v:${streamIndex},a:${streamIndex}`);
    streamIndex++;

    ffmpegArgs.push(
      '-map', '0:v:0', '-map', '0:a:0?',
      `-s:v:${streamIndex}`, '854x480', `-c:v:${streamIndex}`, 'libx264', `-b:v:${streamIndex}`, '1200k',
      `-c:a:${streamIndex}`, 'aac', `-b:a:${streamIndex}`, '128k'
    );
    varStreamMap.push(`v:${streamIndex},a:${streamIndex}`);
    streamIndex++;

    ffmpegArgs.push(
      '-map', '0:v:0', '-map', '0:a:0?',
      `-s:v:${streamIndex}`, '1280x720', `-c:v:${streamIndex}`, 'libx264', `-b:v:${streamIndex}`, '2800k',
      `-c:a:${streamIndex}`, 'aac', `-b:a:${streamIndex}`, '128k'
    );
    varStreamMap.push(`v:${streamIndex},a:${streamIndex}`);
    streamIndex++;

    ffmpegArgs.push(
      '-f', 'hls',
      '-hls_time', '5',
      '-hls_playlist_type', 'vod',
      '-hls_flags', 'independent_segments',
      '-hls_segment_type', 'mpegts',
      '-hls_segment_filename', path.join(outputDir, 'stream_%v_data%02d.ts'),
      '-master_pl_name', 'master.m3u8',
      '-var_stream_map', varStreamMap.join(' '),
      path.join(outputDir, 'stream_%v.m3u8')
    );

    const ffmpegProcess = spawn('ffmpeg', ffmpegArgs);
    let totalDuration = 0;

    const updateStatus = async (data: Partial<typeof initialStatus>) => {
      try {
        const currentData = await fs.promises.readFile(statusFile, 'utf8');
        const current = JSON.parse(currentData);
        await fs.promises.writeFile(statusFile, JSON.stringify({ ...current, ...data }, null, 2));
      } catch (e) {
        // ignore errors reading/writing status
      }
    };

    ffmpegProcess.stderr.on('data', (data) => {
      const str = data.toString();
      
      if (totalDuration === 0) {
        const durationMatch = str.match(/Duration: (\d{2}):(\d{2}):(\d{2}\.\d{2})/);
        if (durationMatch) {
          const hours = parseInt(durationMatch[1], 10);
          const minutes = parseInt(durationMatch[2], 10);
          const seconds = parseFloat(durationMatch[3]);
          totalDuration = (hours * 3600) + (minutes * 60) + seconds;
        }
      }

      const timeMatch = str.match(/time=(\d{2}):(\d{2}):(\d{2}\.\d{2})/);
      if (timeMatch && totalDuration > 0) {
        const hours = parseInt(timeMatch[1], 10);
        const minutes = parseInt(timeMatch[2], 10);
        const seconds = parseFloat(timeMatch[3]);
        const currentTime = (hours * 3600) + (minutes * 60) + seconds;
        
        let percentage = (currentTime / totalDuration) * 100;
        if (percentage > 100) percentage = 100;
        
        updateStatus({
          status: 'processing',
          message: `Processing video... ${percentage.toFixed(2)}%`,
          progress: parseFloat(percentage.toFixed(2))
        });
      }
    });

    ffmpegProcess.on('close', async (code) => {
      if (code === 0) {
        try {
          // 1. Upload to R2
          await updateStatus({
            status: 'processing',
            message: 'Uploading processed video to R2...',
            progress: 99
          });

          // Ensure env vars are present before proceeding
          if (!process.env.R2_ACCOUNT_ID || !process.env.R2_ACCESS_KEY_ID || !process.env.R2_SECRET_ACCESS_KEY || !process.env.R2_BUCKET_NAME) {
             console.error("Missing R2 environment variables");
             throw new Error("Missing R2 environment variables configuration");
          }

          const S3 = new S3Client({
            region: "auto",
            endpoint: `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
            credentials: {
                accessKeyId: process.env.R2_ACCESS_KEY_ID,
                secretAccessKey: process.env.R2_SECRET_ACCESS_KEY,
            },
          });

          const files = await fs.promises.readdir(outputDir);
          
          for (const file of files) {
            if (file === 'status.json') continue;
            
            const filePath = path.join(outputDir, file);
            const fileContent = await fs.promises.readFile(filePath);
            
            let contentType = 'application/octet-stream';
            if (file.endsWith('.m3u8')) contentType = 'application/vnd.apple.mpegurl';
            else if (file.endsWith('.ts')) contentType = 'video/MP2T';
            else if (file.endsWith('.jpg')) contentType = 'image/jpeg';
            else if (file.endsWith('.m4a')) contentType = 'audio/mp4';

            const uploadFileName = `processed/${videoId}/${file}`;

            const command = new PutObjectCommand({
                Bucket: process.env.R2_BUCKET_NAME,
                Key: uploadFileName,
                Body: fileContent,
                ContentType: contentType,
            });

            await S3.send(command);
            
            // Delete the file after successful upload
            await fs.promises.unlink(filePath);
          }

          try {
            await fetch('https://runner.requestcatcher.com/', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ videoId, status: 'success' })
            });
          } catch (webhookError) {
            console.error('Webhook failed:', webhookError);
          }

          updateStatus({
            status: 'success',
            message: 'Video processed and uploaded to R2 successfully',
            playlistUrl: `/processed/${videoId}/master.m3u8`,
            progress: 100
          });

        } catch (uploadError: any) {
          console.error("Upload error:", uploadError);
          updateStatus({
            status: 'error',
            error: `Failed to upload to R2: ${uploadError.message}`
          });
          
          try {
            await fetch('https://runner.requestcatcher.com/', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ videoId, status: 'error', error: uploadError.message })
            });
          } catch (e) {}
        }

      } else {
        updateStatus({
          status: 'error',
          error: `FFmpeg exited with code ${code}`
        });

        try {
          await fetch('https://runner.requestcatcher.com/', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ videoId, status: 'error', error: `FFmpeg exited with code ${code}` })
          });
        } catch (e) {}
      }
    });
    
    ffmpegProcess.on('error', (err) => {
      updateStatus({
        status: 'error',
        error: err.message
      });
    });

    const resp = NextResponse.json({ videoId, message: 'Processing started in background' });
    return setCorsHeaders(resp);

  } catch (error: any) {
    const resp = NextResponse.json({ error: error.message || 'An error occurred' }, { status: 500 });
    return setCorsHeaders(resp);
  }
}
