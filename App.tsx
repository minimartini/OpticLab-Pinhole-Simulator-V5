

import React, { useState, useEffect, useRef } from 'react';
import exifr from 'exifr';
import ControlPanel from './components/ControlPanel';
import Viewport from './components/Viewport';
import { CameraConfig, ApertureConfig, ApertureType, SimulationResult, EXIFData, WorkerMetadata } from './types';
import { calculatePhysics, DEFAULT_WAVELENGTH } from './utils/physics';
import { generateLightSourceImage } from './utils/imageProcessing';
import { WORKER_SOURCE } from './utils/simulationEngine';

const App: React.FC = () => {
  const [camera, setCamera] = useState<CameraConfig>({
      focalLength: 50,
      sensorWidth: 35.9, // Nikon Z FX
      sensorHeight: 23.9,
      wavelength: DEFAULT_WAVELENGTH,
      iso: 100, 
      modelName: 'nikon_z',
      flangeDistance: 16.0
  });

  const [aperture, setAperture] = useState<ApertureConfig>({
      type: ApertureType.PINHOLE,
      diameter: 0.23, // Approx optimal for 50mm
      engine: 'WAVE', 
      resolution: 1024,
      useChromaticAberration: true, 
      useVignetting: true,
      addSensorNoise: true,
      hdrBoost: 1.0, 
      toneMapping: 'LINEAR',
      borderMode: 'REFLECT' 
  });

  const [simResult, setSimResult] = useState<SimulationResult>({
      geometricBlur: 0,
      diffractionBlur: 0,
      totalBlur: 0,
      optimalDiameter: 0,
      fNumber: 0,
      tStop: 0,
      fovH: 0,
      fovV: 0,
      focalLength35mm: 0,
      maxFootprint: 0,
      isDiffractionLimited: false,
      effectiveDiameter: 0
  });

  const [simMeta, setSimMeta] = useState<WorkerMetadata | null>(null);

  const [originalImage, setOriginalImage] = useState<ImageData | null>(null);
  const [processedImage, setProcessedImage] = useState<ImageData | null>(null);
  const [isProcessing, setIsProcessing] = useState(false);
  const [progress, setProgress] = useState<{ label: string, value: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [exposure, setExposure] = useState(0.0); // Default 0 EV
  const [sourceIntensity, setSourceIntensity] = useState(10.0); 
  
  // EXIF State
  const [sourceEXIF, setSourceEXIF] = useState<EXIFData | null>(null);
  
  const workerRef = useRef<Worker | null>(null);
  const workerUrlRef = useRef<string | null>(null);

  useEffect(() => {
      const res = calculatePhysics(camera, aperture);
      setSimResult(res);
  }, [camera, aperture]);

  useEffect(() => {
      // Initial Optimization on load
      const lambda = (camera.wavelength || 550) * 1e-6;
      const optimal = 1.9 * Math.sqrt(camera.focalLength * lambda);
      setAperture(prev => ({...prev, diameter: parseFloat(optimal.toFixed(3))}));

      return () => {
        terminateWorker();
      };
  }, []);

  const terminateWorker = () => {
      if (workerRef.current) {
          workerRef.current.terminate();
          workerRef.current = null;
      }
      if (workerUrlRef.current) {
          URL.revokeObjectURL(workerUrlRef.current);
          workerUrlRef.current = null;
      }
  };

  const handleUpload = async (file: File) => {
      // Clear previous results
      setProcessedImage(null);
      setError(null);
      
      let orientation = 1;

      try {
          const exif = await exifr.parse(file, ['FNumber', 'ExposureTime', 'ISOSpeedRatings', 'FocalLength', 'Make', 'Model', 'Orientation']);
          if (exif) {
              setSourceEXIF({
                  fNumber: exif.FNumber,
                  exposureTime: exif.ExposureTime,
                  iso: exif.ISOSpeedRatings,
                  focalLength: exif.FocalLength,
                  make: exif.Make,
                  model: exif.Model
              });
              if (exif.Orientation) {
                  orientation = exif.Orientation;
              }
          } else {
              setSourceEXIF(null);
          }
      } catch (err) {
          console.warn("EXIF extraction failed", err);
          setSourceEXIF(null);
      }

      // Use URL.createObjectURL instead of FileReader for better memory performance
      const objectUrl = URL.createObjectURL(file);
      const img = new Image();
      
      img.onload = () => {
          const canvas = document.createElement('canvas');
          
          let w = img.width;
          let h = img.height;
          
          // Determine logical dimensions after rotation
          const isRotated90 = [5, 6, 7, 8].includes(orientation);
          const logicalW = isRotated90 ? h : w;
          const logicalH = isRotated90 ? w : h;

          // Auto-rotate sensor to match image orientation
          const isImgPortrait = logicalH > logicalW;
          const isSensorPortrait = camera.sensorHeight > camera.sensorWidth;
          
          if (isImgPortrait !== isSensorPortrait) {
              if (logicalH !== logicalW && camera.sensorHeight !== camera.sensorWidth) {
                  setCamera(prev => ({
                      ...prev,
                      sensorWidth: prev.sensorHeight,
                      sensorHeight: prev.sensorWidth
                  }));
              }
          }

          // Downscale large images for UI responsiveness
          const maxDim = 2048; 
          let scale = 1;
          if (logicalW > maxDim || logicalH > maxDim) {
              scale = Math.min(maxDim/logicalW, maxDim/logicalH);
          }
          
          // Canvas Size is the final visual size
          const finalW = Math.round(logicalW * scale);
          const finalH = Math.round(logicalH * scale);
          
          canvas.width = finalW;
          canvas.height = finalH;
          
          const ctx = canvas.getContext('2d');
          if (ctx) {
              ctx.save();
              
              // Handle Orientation Transforms
              // Based on standard EXIF Orientation Tags 1-8
              switch (orientation) {
                  case 2: ctx.transform(-1, 0, 0, 1, finalW, 0); break;
                  case 3: ctx.transform(-1, 0, 0, -1, finalW, finalH); break;
                  case 4: ctx.transform(1, 0, 0, -1, 0, finalH); break;
                  case 5: ctx.transform(0, 1, 1, 0, 0, 0); break;
                  case 6: ctx.transform(0, 1, -1, 0, finalW, 0); break;
                  case 7: ctx.transform(0, -1, -1, 0, finalW, finalH); break;
                  case 8: ctx.transform(0, -1, 1, 0, 0, finalH); break;
                  default: break;
              }

              // Draw image using its NATURAL dimensions scaled down
              // If rotated (5-8), we are drawing into a context that has been rotated, 
              // so we draw with the scaled width/height of the SOURCE image.
              const drawW = Math.round(w * scale);
              const drawH = Math.round(h * scale);
              
              ctx.drawImage(img, 0, 0, drawW, drawH);
              ctx.restore();

              setOriginalImage(ctx.getImageData(0, 0, finalW, finalH));
          }
          
          // Cleanup
          URL.revokeObjectURL(objectUrl);
      };
      
      img.onerror = () => {
          setError("Failed to load image");
          URL.revokeObjectURL(objectUrl);
      };
      
      img.src = objectUrl;
  };

  const onSimulate = async () => {
      if (isProcessing) return;
      
      let sourceData = originalImage;
      if (!sourceData) {
          // Create a simple point light for fallback
          sourceData = generateLightSourceImage(800, 600, 0.5, camera.sensorWidth);
          setOriginalImage(sourceData);
      }

      setIsProcessing(true);
      setProgress({ label: 'Preparing Worker...', value: 0 });
      setError(null);
      setSimMeta(null);

      // Re-instantiate worker if needed
      if (!workerRef.current) {
          const blob = new Blob([WORKER_SOURCE], { type: 'application/javascript' });
          const url = URL.createObjectURL(blob);
          workerUrlRef.current = url;
          workerRef.current = new Worker(url);
      }

      const worker = workerRef.current;
      
      // Handle Custom Mask
      let maskBitmap: ImageBitmap | undefined;
      if (aperture.type === ApertureType.CUSTOM && aperture.maskImage) {
           try {
               const resp = await fetch(aperture.maskImage);
               const blob = await resp.blob();
               maskBitmap = await createImageBitmap(blob);
           } catch (e) {
               console.error("Failed to load mask", e);
           }
      }

      worker.onmessage = (e) => {
          if (e.data.type === 'progress') {
              setProgress(e.data);
          } else if (e.data.success) {
              const bmp = e.data.processed as ImageBitmap;
              
              // Draw result to canvas to extract ImageData
              const canvas = document.createElement('canvas');
              canvas.width = bmp.width;
              canvas.height = bmp.height;
              const ctx = canvas.getContext('2d');
              ctx?.drawImage(bmp, 0, 0);
              
              setProcessedImage(ctx?.getImageData(0,0, bmp.width, bmp.height) || null);
              
              if (e.data.metadata) {
                  setSimMeta(e.data.metadata);
              }
              
              setIsProcessing(false);
              setProgress(null);
              // Clean up bitmap
              bmp.close();
          } else {
              setError(e.data.error || "Unknown Error");
              setIsProcessing(false);
              setProgress(null);
          }
      };
      
      worker.onerror = (e) => {
          setError("Worker Error: " + e.message);
          setIsProcessing(false);
          setProgress(null);
      };

      worker.postMessage({
          camera,
          aperture,
          imageData: sourceData,
          exposure,
          sourceIntensity,
          maskBitmap,
          diffractionBlur: simResult.diffractionBlur // Pass physics result
      }, maskBitmap ? [maskBitmap] : undefined);
  };

  const handleDownload = () => {
      if (!processedImage) return;
      const canvas = document.createElement('canvas');
      canvas.width = processedImage.width;
      canvas.height = processedImage.height;
      const ctx = canvas.getContext('2d');
      ctx?.putImageData(processedImage, 0, 0);
      const link = document.createElement('a');
      link.download = `opticlab_sim_${Date.now()}.png`;
      link.href = canvas.toDataURL('image/png', 1.0);
      link.click();
  };

  return (
    <div className="flex flex-col-reverse md:flex-row h-screen w-screen overflow-hidden bg-black text-white selection:bg-science-500/30">
        <ControlPanel 
            camera={camera} setCamera={setCamera}
            aperture={aperture} setAperture={setAperture}
            simResult={simResult}
            isProcessing={isProcessing}
            onSimulate={onSimulate}
            onCancel={() => {
                terminateWorker();
                setIsProcessing(false);
                setProgress(null);
            }}
            exposure={exposure}
            setExposure={setExposure}
            sourceIntensity={sourceIntensity}
            setSourceIntensity={setSourceIntensity}
            subjectDistance={2000} // Dummy prop
            setSubjectDistance={() => {}} 
            sourceEXIF={sourceEXIF}
            simMeta={simMeta}
        />
        <Viewport 
            originalImage={originalImage}
            processedImage={processedImage}
            onUpload={handleUpload}
            onClear={() => { setOriginalImage(null); setProcessedImage(null); }}
            isProcessing={isProcessing}
            progress={progress}
            error={error}
            onDownload={handleDownload}
        />
    </div>
  );
};

export default App;
