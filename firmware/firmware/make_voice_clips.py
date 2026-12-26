"""From firmware directory run python3 make_voice_clips.py with espeak and ffmpeg on PATH."""
from pathlib import Path
from subprocess import check_output
import struct
clips={
 'READY':'Iris ready','OBJ_CAUTION':'Object detected. Slow down.',
 'OBJ_DANGER':'Warning. Very close obstacle. Stop now.',
 'FALL':'Possible fall. Press the button to cancel.',
 'SHOUT':'Loud shouting detected. Press the button to cancel.',
 'SOS':'S O S activated. Press the button to cancel.',
 'REMIND':'Press the button to cancel.',
 'SENT':'Countdown finished. Check the phone for delivery.',
 'CANCELLED':'Alert cancelled.','ALERT_END':'Local alarm ended.',
 'PHONE_ON':'Phone connected.','PHONE_OFF':'Phone disconnected.',
 'GPS_ON':'G P S signal found.','GPS_OFF':'G P S signal lost.',
 'IMU_LOST':'Warning. Motion sensor lost.'
}
with Path('project_iris_wifi/voice_clips.h').open('w') as f:
 print('#pragma once\nstatic constexpr int VOICE_RATE=16000;',file=f)
 print('enum VoiceId { '+', '.join('V_'+k for k in clips)+', V_COUNT };',file=f)
 print('struct VoiceClip {const int16_t *data; uint32_t samples; const char *text;};',file=f)
 for key,word in clips.items():
  wav=check_output(['espeak','-s','164','--stdout',word])
  audio=check_output(['ffmpeg','-loglevel','error','-i','pipe:0','-f','s16le','-ar','16000','-ac','1','pipe:1'],input=wav)
  samples=struct.unpack('<%dh'%(len(audio)//2),audio)
  print('static const int16_t sound_'+key+'[] PROGMEM={',file=f)
  for i in range(0,len(samples),32):print(','.join(map(str,samples[i:i+32]))+',',file=f)
  print('};',file=f)
 print('static const VoiceClip VOICE_CLIPS[]={',file=f)
 for k,text in clips.items():print('{sound_%s,sizeof(sound_%s)/2,"%s"},'%(k,k,text),file=f)
 print('};',file=f)
