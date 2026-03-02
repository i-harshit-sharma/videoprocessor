import { NextResponse } from 'next/server';
import path from 'path';
import fs from 'fs';

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const videoId = searchParams.get('videoId');

    if (!videoId) {
      return NextResponse.json({ error: 'Video ID is required' }, { status: 400 });
    }

    const statusFile = path.join(process.cwd(), 'public', 'processed', videoId, 'status.json');

    if (!fs.existsSync(statusFile)) {
      return NextResponse.json({ status: 'not_found', message: 'Status file not found' }, { status: 404 });
    }

    const data = fs.readFileSync(statusFile, 'utf8');
    const statusData = JSON.parse(data);

    return NextResponse.json(statusData);
  } catch (error: any) {
    return NextResponse.json({ error: error.message || 'An error occurred' }, { status: 500 });
  }
}
