package org.nour.app;

import android.os.*;
import android.speech.*;
import android.content.Intent;
import android.media.AudioManager;
import java.util.ArrayList;

// All recognizer lifecycle calls are serialized on the main looper.
final class Ears {
 final Main owner;
 final Handler handler=new Handler(Looper.getMainLooper());
 SpeechRecognizer recognizer;
 boolean enabled, foreground, asked, talking, working, listening, fallback;
 String language="en-US", utterance="";
 int generation, failures;
 Ears(Main a){owner=a;}
 void configure(String lang){
   enabled=!lang.isEmpty();
   if(!enabled){reset();return;}
   if(!lang.equals(language)){language=lang;fallback=false;reset();}
   schedule(400);
 }
 void reset(){
   generation++;
   handler.removeCallbacksAndMessages(null);
   listening=false;
   if(recognizer!=null){recognizer.cancel();recognizer.destroy();recognizer=null;}
 }
 void cancel(){
   generation++;
   handler.removeCallbacksAndMessages(null);
   if(recognizer!=null&&listening)recognizer.cancel();
   listening=false;
 }
 void speaking(String id){
   if(!enabled)return;
   cancel();talking=true;utterance=id;
 }
 void finished(String id){
   if(!id.equals(utterance))return;
   talking=false;schedule(500);
 }
 void schedule(long delay){
   if(!enabled||!foreground||talking||working||listening)return;
   handler.removeCallbacksAndMessages(null);
   handler.postDelayed(this::start,delay);
 }
 void start(){
   if(!enabled||!foreground||talking||working||listening)return;
   if(owner.checkSelfPermission("android.permission.RECORD_AUDIO")!=0){
     if(!asked){
       asked=true;
       owner.requestPermissions(new String[]{"android.permission.RECORD_AUDIO"},31);
     }else owner.emit("micFault","permission");
     return;
   }
   if(!SpeechRecognizer.isRecognitionAvailable(owner)){owner.emit("micFault","service");return;}
   try{
     if(recognizer==null){
       if(Build.VERSION.SDK_INT>=31&&!fallback&&SpeechRecognizer.isOnDeviceRecognitionAvailable(owner))
         recognizer=SpeechRecognizer.createOnDeviceSpeechRecognizer(owner);
       else recognizer=SpeechRecognizer.createSpeechRecognizer(owner);
     }
     final int ticket=++generation;
     listening=true;
     recognizer.setRecognitionListener(new RecognitionListener(){
       public void onReadyForSpeech(Bundle b){
         if(ticket==generation)owner.getSystemService(Vibrator.class).vibrate(VibrationEffect.createOneShot(28,-1));
       }
       public void onResults(Bundle b){
         if(ticket!=generation)return;
         ArrayList<String> results=b.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
         if(results==null||results.isEmpty()){onError(7);return;}
         generation++;listening=false;failures=0;
         handler.removeCallbacksAndMessages(null);
         owner.emit("utterance",results.get(0));
         schedule(650);
       }
       public void onError(int code){
         if(ticket!=generation)return;
         generation++;listening=false;
         handler.removeCallbacksAndMessages(null);
         if(code==6||code==7){failures=0;owner.emit("silence","");schedule(650);return;}
         if(code==9){owner.emit("micFault","permission");return;}
         if(!fallback){fallback=true;reset();schedule(800);return;}
         if(++failures==3)owner.emit("micFault","retry");
         reset();schedule(Math.min(12000,1200L*failures));
       }
       public void onBeginningOfSpeech(){}
       public void onEndOfSpeech(){}
       public void onRmsChanged(float rms){}
       public void onBufferReceived(byte[] b){}
       public void onPartialResults(Bundle b){}
       public void onEvent(int e,Bundle b){}
     });
     Intent intent=new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
        .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL,RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
        .putExtra(RecognizerIntent.EXTRA_LANGUAGE,language)
        .putExtra(RecognizerIntent.EXTRA_MAX_RESULTS,1);
     recognizer.startListening(intent);
     handler.postDelayed(()->{if(ticket==generation){reset();schedule(700);}},22000);
   }catch(RuntimeException e){reset();fallback=true;schedule(3000);}
 }
}
