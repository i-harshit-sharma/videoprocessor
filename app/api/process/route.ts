import { NextResponse } from 'next/server';
import { spawn } from 'child_process';
import path from 'path';
import fs from 'fs';
import { S3Client, PutObjectCommand } from "@aws-sdk/client-s3";

export async function POST(request: Request) {
  try {
    const { videoUrl } = await request.json();

    if (!videoUrl) {
      return NextResponse.json({ error: 'Video URL is required' }, { status: 400 });
    }

    const videoId = Date.now().toString();
    const outputDir = path.join(process.cwd(), 'public', 'processed', videoId);
    const statusFile = path.join(outputDir, 'status.json');

    if (!fs.existsSync(outputDir)) {
      fs.mkdirSync(outputDir, { recursive: true });
    }

    // Initial status
    const initialStatus = {
      status: 'starting',
      message: 'Starting FFmpeg process...',
      progress: 0,
      playlistUrl: '',
      error: ''
    };
    fs.writeFileSync(statusFile, JSON.stringify(initialStatus, null, 2));

    let ffmpegArgs: string[] = [];
    
    // Base args
    ffmpegArgs.push(
      '-i', videoUrl,
      '-preset', 'veryfast', // use veryfast instead of fast to save memory
      '-threads', '1',       // strict limit on threading
      '-max_muxing_queue_size', '1024', // reduce memory buffering for streams
      '-g', '48', // keyframe interval
      '-sc_threshold', '0',
    );

    let varStreamMap = [];
    let streamIndex = 0;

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

    // Use a small throttle to avoid spamming file writes, though writing async is usually fine.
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
      
      // Parse duration: Duration: 00:01:23.45
      if (totalDuration === 0) {
        const durationMatch = str.match(/Duration: (\d{2}):(\d{2}):(\d{2}\.\d{2})/);
        if (durationMatch) {
          const hours = parseInt(durationMatch[1], 10);
          const minutes = parseInt(durationMatch[2], 10);
          const seconds = parseFloat(durationMatch[3]);
          totalDuration = (hours * 3600) + (minutes * 60) + seconds;
        }
      }

      // Parse current time: time=00:00:15.23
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

          const S3 = new S3Client({
            region: "auto",
            endpoint: `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
            credentials: {
                accessKeyId: process.env.R2_ACCESS_KEY_ID!,
                secretAccessKey: process.env.R2_SECRET_ACCESS_KEY!,
            },
          });

          // Read all files in the output directory
          const files = await fs.promises.readdir(outputDir);
          
          for (const file of files) {
            if (file === 'status.json') continue;
            
            const filePath = path.join(outputDir, file);
            const fileContent = await fs.promises.readFile(filePath);
            
            let contentType = 'application/octet-stream';
            if (file.endsWith('.m3u8')) contentType = 'application/vnd.apple.mpegurl';
            else if (file.endsWith('.ts')) contentType = 'video/MP2T';

            const uploadFileName = `processed/${videoId}/${file}`;

            const command = new PutObjectCommand({
                Bucket: process.env.R2_BUCKET_NAME!,
                Key: uploadFileName,
                Body: fileContent,
                ContentType: contentType,
            });

            await S3.send(command);
          }

          // 2. Call Webhook
          try {
            await fetch('https://runner.requestcatcher.com/', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ videoId, status: 'success' })
            });
          } catch (webhookError) {
            console.error('Webhook failed:', webhookError);
          }

          // 3. Mark success locally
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
          
          // Call Webhook with error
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

        // Call Webhook with error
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

    return NextResponse.json({ videoId, message: 'Processing started in background' });

  } catch (error: any) {
    return NextResponse.json({ error: error.message || 'An error occurred' }, { status: 500 });
  }
}
