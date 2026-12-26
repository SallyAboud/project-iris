package org.nour.app;

import android.app.*;
import android.content.*;
import android.location.*;
import android.media.*;
import android.net.Uri;
import android.os.*;
import android.speech.*;
import android.speech.tts.*;
import android.view.*;
import android.webkit.*;
import android.widget.*;
import org.json.*;
import java.util.Locale;
import java.io.*;

public class Main extends Activity implements LocationListener {
 WebView web;
 TextToSpeech voice;
 volatile boolean ready;
 final Ears ears=new Ears(this);
 void completed(String id,boolean ok){
   runOnUiThread(()->{ears.finished(id);if(!ok)emit("error","Speech unavailable / تعذر النطق");emit("done",id);});
 }
 void say(String text,String language,String id,int retry){
   if(isDestroyed())return;
   if(!ready&&retry<20&&web!=null){web.postDelayed(()->say(text,language,id,retry+1),150);return;}
   if(!ready||voice.setLanguage(Locale.forLanguageTag(language))<0||voice.speak(text,TextToSpeech.QUEUE_FLUSH,null,id)<0)
      completed(id,false);
 }
 protected void onResume(){super.onResume();ears.foreground=true;ears.schedule(500);}
 protected void onPause(){
   ears.foreground=false;ears.reset();
   super.onPause();
 }
 String origin;
 Hub hub;
 LocationManager gps;
 Ringtone alarm;
 ValueCallback<Uri[]> selection;
 void emit(String type,String data){
   String js="receive("+JSONObject.quote(type)+","+JSONObject.quote(data)+")";
   runOnUiThread(()->{if(web!=null)web.evaluateJavascript(js,null);});
 }
 public void onCreate(Bundle state){
   super.onCreate(state);
   getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON|WindowManager.LayoutParams.FLAG_SECURE);
   gps=getSystemService(LocationManager.class);
   voice=new TextToSpeech(this,s->{
     ready=s==0;
     if(ready)voice.setOnUtteranceProgressListener(new UtteranceProgressListener(){
       public void onStart(String id){}
       public void onDone(String id){completed(id,true);}
       public void onError(String id){completed(id,false);}
     });
   });
   // The page asks "glasses wearer or guide?" first. Settings are one tap away from there.
   origin=getSharedPreferences("voice",0).getString("host",getPreferences(0).getString("host","http://127.0.0.1:8080"));
   open();
 }
 boolean inSettings;
 void closeLinks(){
   ears.configure("");voice.stop();ears.talking=false;
   serialConnect(false);
   if(hub!=null){hub.shutdown();hub=null;}
   gps.removeUpdates(this);
 }
 void settings(){
   closeLinks();
   if(web!=null){WebView old=web;web=null;setup();old.destroy();}
   else setup();
 }
 @Override public void onBackPressed(){
   if(inSettings)open();else super.onBackPressed();
 }
 final java.util.concurrent.ExecutorService irisIO=java.util.concurrent.Executors.newSingleThreadExecutor();
 String irisAddress(){return getSharedPreferences("voice",0).getString("iris","");}
 IrisSerial serial;
 boolean useSerial(){return getSharedPreferences("voice",0).getBoolean("spp",false);}
 void serialConnect(boolean enable){
   if(serial!=null){serial.close();serial=null;}
   if(!enable)return;
   if(Build.VERSION.SDK_INT>=31&&checkSelfPermission("android.permission.BLUETOOTH_CONNECT")!=0){
     requestPermissions(new String[]{"android.permission.BLUETOOTH_CONNECT"},33);return;
   }
   serial=new IrisSerial(this);serial.start();
 }
 void setup(){
   inSettings=true;
   LinearLayout box=new LinearLayout(this);
   box.setOrientation(1);box.setPadding(42,120,42,48);
   TextView title=new TextView(this);title.setText("Settings  •  الإعدادات\n\nTrusted server address\nعنوان الخادم الموثوق");title.setTextSize(26);
   EditText addr=new EditText(this);addr.setText(origin);
   Button go=new Button(this);go.setText("Save  •  حفظ");go.setMinHeight(160);
   EditText label=new EditText(this);
   label.setHint("Optional glasses label • sg1:id:key");label.setInputType(129);
   TextView hint=new TextView(this);
   hint.setText("Glasses camera IP (ESP32-CAM) • عنوان كاميرا النظارة");
   EditText ip=new EditText(this);ip.setHint("192.168.1.42");ip.setSingleLine();ip.setText(irisAddress());
   Button test=new Button(this);test.setText("Test Iris camera • اختبار الكاميرا");
   TextView result=new TextView(this);result.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
   ImageView preview=new ImageView(this);preview.setAdjustViewBounds(true);preview.setMaxHeight(520);
   test.setOnClickListener(v->{
     final String address;
     try{address=IrisCamera.address(ip.getText().toString());}
     catch(Exception e){ip.setError("Enter the private camera IPv4 address");return;}
     test.setEnabled(false);preview.setImageDrawable(null);result.setText("Checking camera…");
     irisIO.execute(()->{
       try{
         byte[] bytes=IrisCamera.capture(address);
         android.graphics.BitmapFactory.Options bounds=new android.graphics.BitmapFactory.Options();
         bounds.inJustDecodeBounds=true;
         android.graphics.BitmapFactory.decodeByteArray(bytes,0,bytes.length,bounds);
         if(bounds.outWidth<1||bounds.outHeight<1||bounds.outWidth>1600||bounds.outHeight>1600)throw new IOException();
         android.graphics.Bitmap image=android.graphics.BitmapFactory.decodeByteArray(bytes,0,bytes.length);
         if(image==null||image.getWidth()>1600||image.getHeight()>1600)throw new IOException();
         runOnUiThread(()->{preview.setImageBitmap(image);result.setText("Frame received. Tap Save to keep it. • تم استلام الصورة");test.setEnabled(true);});
       }catch(Exception e){
         runOnUiThread(()->{test.setEnabled(true);result.setText("Camera unavailable. Check IP, enable signal and Wi-Fi. Close browser video. • تحقق من اتصال الكاميرا");});
       }
     });
   });
   CheckBox spp=new CheckBox(this);
   spp.setText("Iris-Glasses • Bluetooth Classic controller");spp.setChecked(useSerial());
   box.addView(title);box.addView(addr);box.addView(label);box.addView(hint);box.addView(ip);box.addView(spp);
   box.addView(test);box.addView(result);box.addView(preview);box.addView(go);
   ScrollView scroll=new ScrollView(this);scroll.addView(box);setContentView(scroll);
   go.setOnClickListener(v->{
      String host=addr.getText().toString().trim().replaceAll("/+$","");
      if(!host.matches("https://[A-Za-z0-9.-]+(:[0-9]{1,5})?|http://(127[.]0[.]0[.]1|10[.]0[.]2[.]2):[0-9]{1,5}")){
        addr.setError("Use HTTPS / استخدم HTTPS");return;
      }
      String code=label.getText().toString().trim();
      if(!code.isEmpty()&&!code.matches("sg1:[A-Za-z0-9_-]{1,64}:[A-Za-z0-9_-]{43}=?")){
        label.setError("Invalid glasses label");return;
      }
      String iris=ip.getText().toString().trim();
      try{if(!iris.isEmpty())iris=IrisCamera.address(iris);}
      catch(Exception e){ip.setError("Invalid private camera IPv4 address");return;}
      getSharedPreferences("voice",0).edit().putString("iris",iris).putBoolean("spp",spp.isChecked()).apply();
      origin=host;
      if(!code.isEmpty())Vault.access(this,"board",code);
      getSharedPreferences("voice",0).edit().putString("host",host).apply(); open();
   });
 }
 void open(){
   inSettings=false;
   web=new WebView(this);
   web.setOnApplyWindowInsetsListener((v,i)->{v.setPadding(0,i.getSystemWindowInsetTop(),0,i.getSystemWindowInsetBottom());return i;});
   web.getSettings().setJavaScriptEnabled(true);
   web.getSettings().setAllowFileAccess(false);web.getSettings().setAllowContentAccess(false);
   web.getSettings().setCacheMode(WebSettings.LOAD_NO_CACHE);
   web.addJavascriptInterface(new Bridge(),"Phone");
   web.setWebChromeClient(new WebChromeClient(){
     public boolean onShowFileChooser(WebView view,ValueCallback<Uri[]> cb,FileChooserParams params){
       if(selection!=null)selection.onReceiveValue(null);
       selection=cb;
       try{startActivityForResult(new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("image/*"),7);return true;}
       catch(Exception e){selection=null;return false;}
     }
   });
   web.setWebViewClient(new WebViewClient(){
     public boolean shouldOverrideUrlLoading(WebView w,WebResourceRequest r){return true;}
     public WebResourceResponse shouldInterceptRequest(WebView w,WebResourceRequest r){
       String url=r.getUrl().toString();
       for(String asset:new String[]{"index.html","app.js","style.css"}){
         if(url.equals(origin+"/"+asset))try{
           return new WebResourceResponse(asset.endsWith("html")?"text/html":asset.endsWith("js")?"application/javascript":"text/css","UTF-8",getAssets().open(asset));
         }catch(IOException ignored){}
       }
       if(!r.isForMainFrame()&&(url.startsWith(origin+"/v1/")||url.startsWith("https://tile.openstreetmap.org/")))return null;
       return new WebResourceResponse("text/plain","UTF-8",null);
     }
   });
   setContentView(web); web.loadUrl(origin+"/index.html");
 }
 public class Bridge {
   @JavascriptInterface public void speak(String text,String language,String id){
     runOnUiThread(()->{ears.speaking(id);say(text,language,id,0);});
   }
   @JavascriptInterface public void handsFree(String lang){runOnUiThread(()->ears.configure(lang));}
   @JavascriptInterface public void quiet(){runOnUiThread(()->{voice.stop();ears.talking=false;ears.schedule(450);});}
   @JavascriptInterface public boolean irisClassic(){return useSerial();}
   @JavascriptInterface public void irisLink(boolean on){runOnUiThread(()->serialConnect(on));}
   @JavascriptInterface public void irisCommand(String cmd){runOnUiThread(()->{if(serial!=null)serial.command(cmd);});}
   @JavascriptInterface public boolean irisConfigured(){return !irisAddress().isEmpty();}
   @JavascriptInterface public void irisFrame(int id){
     String address=irisAddress();
     irisIO.execute(()->{
       try{
         byte[] data=IrisCamera.capture(address);
         emit("iris",id+":"+android.util.Base64.encodeToString(data,android.util.Base64.NO_WRAP));
       }catch(Exception e){emit("iris",id+":");}
     });
   }
   @JavascriptInterface public void settings(){runOnUiThread(()->{if(!inSettings)Main.this.settings();});}
   @JavascriptInterface public void returnToLogin(){
     runOnUiThread(()->{
       if(web!=null&&!isFinishing()){
         web.clearHistory();
         web.loadUrl(origin+"/index.html");
       }
     });
   }
   @JavascriptInterface public void finishVoice(){runOnUiThread(()->finish());}
   @JavascriptInterface public String remember(String value){return Vault.access(Main.this,"session",value);}
   @JavascriptInterface public String restore(){return Vault.access(Main.this,"session",null);}
   @JavascriptInterface public String label(){return Vault.access(Main.this,"board",null);}
   @JavascriptInterface public void saveLabel(String value){Vault.access(Main.this,"board",value);}
   @JavascriptInterface public void voiceLang(String lang){getSharedPreferences("voice",0).edit().putString("language",lang).apply();}
   @JavascriptInterface public String savedLang(){return getSharedPreferences("voice",0).getString("language","");}
   @JavascriptInterface public void listen(String lang){
     runOnUiThread(()->{try{
       startActivityForResult(new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
        .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL,RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
        .putExtra(RecognizerIntent.EXTRA_LANGUAGE,lang),4);
     }catch(Exception ex){emit("error","Install speech recognition / ثبّت التعرف على الصوت");}});
   }
   @JavascriptInterface public void buzz(int ms){getSystemService(Vibrator.class).vibrate(VibrationEffect.createOneShot(Math.max(1,Math.min(ms,1500)),-1));}
   @JavascriptInterface public void locate(boolean on){runOnUiThread(()->{
     gps.removeUpdates(Main.this);
     if(!on)return;
     if(checkSelfPermission("android.permission.ACCESS_FINE_LOCATION")!=0){
       requestPermissions(new String[]{"android.permission.ACCESS_FINE_LOCATION","android.permission.ACCESS_COARSE_LOCATION"},5);return;
     }
     startGps();
   });}
   @JavascriptInterface public void alerts(){runOnUiThread(()->{
     try{Class.forName("org.nour.app.Alerts").getMethod("register",Main.class).invoke(null,Main.this);}
     catch(ClassNotFoundException demo){emit("foreground","");}
     catch(Exception e){emit("error","Push unavailable / الإشعارات غير متاحة");}
     if(Build.VERSION.SDK_INT>=33&&checkSelfPermission("android.permission.POST_NOTIFICATIONS")!=0)
        requestPermissions(new String[]{"android.permission.POST_NOTIFICATIONS"},6);
   });}
   @JavascriptInterface public void ring(String message){runOnUiThread(()->{
     NotificationManager nm=getSystemService(NotificationManager.class);
     if(alarm!=null)alarm.stop();
     nm.cancel(9);
     if(message.isEmpty())return;
     alarm=RingtoneManager.getRingtone(Main.this,RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM));
     if(alarm!=null)alarm.play();
     nm.createNotificationChannel(new NotificationChannel("urgent","Emergency",4));
     nm.notify(9,new Notification.Builder(Main.this,"urgent").setSmallIcon(android.R.drawable.ic_dialog_alert)
      .setVisibility(Notification.VISIBILITY_PRIVATE).setContentTitle("Nour • SOS").setContentText(message).build());
   });}
   @JavascriptInterface public void map(double lat,double lng){runOnUiThread(()->{
     try{startActivity(new Intent(Intent.ACTION_VIEW,Uri.parse("https://maps.google.com/?q="+lat+","+lng)));}
     catch(Exception ex){emit("error","Maps unavailable / الخرائط غير متاحة");}
   });}
   @JavascriptInterface public void connect(String label){
     runOnUiThread(()->{
       if(hub!=null){hub.shutdown();hub=null;}
       if(label.isEmpty())return;
       try{hub=new Hub(Main.this,label);hub.start();}catch(Exception e){emit("error","Check device label / راجع رمز الجهاز");}
     });
   }
   @JavascriptInterface public void send(String board,String json){if(hub!=null)hub.command(board,json);}
   @JavascriptInterface public void audio(String b64){if(hub!=null)hub.play(b64);}
   @JavascriptInterface public int battery(){return getSystemService(BatteryManager.class).getIntProperty(4);}
 }
 void startGps(){
   try{
     String provider=checkSelfPermission("android.permission.ACCESS_FINE_LOCATION")==0?"gps":"network";
     if(!gps.isProviderEnabled(provider))throw new Exception();
     gps.requestLocationUpdates(provider,5000L,0f,this);
   }catch(Exception e){emit("error","Enable phone location / فعّل الموقع");}
 }
 public void onRequestPermissionsResult(int id,String[] p,int[] r){
   if(id==33){
     if(r.length>0&&r[0]==0)serialConnect(true);
     else emit("spp","denied");
   }
   if(id==31)ears.schedule(500);
   if(id==5)startGps();
   if(id==6&&(r.length<1||r[0]!=0))emit("error","Notifications denied / الإشعارات مغلقة");
 }
 public void onLocationChanged(Location l){
   emit("phone", "["+l.getLatitude()+","+l.getLongitude()+","+l.getTime()+","+(l.hasAccuracy()?l.getAccuracy():"null")+","+JSONObject.quote(l.getProvider())+"]");
 }
 public void onProviderDisabled(String p){emit("error","GPS off / الموقع مغلق");}
 public void onProviderEnabled(String p){}
 public void onStatusChanged(String p,int s,Bundle b){}
 protected void onActivityResult(int req,int result,Intent data){
   super.onActivityResult(req,result,data);
   if(req==7){
     Uri file=data==null?null:data.getData();
     if(selection!=null)selection.onReceiveValue(result==RESULT_OK&&file!=null&&"content".equals(file.getScheme())?new Uri[]{file}:null);
     selection=null;return;
   }
   if(req==4&&result==RESULT_OK&&data!=null&&data.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS)!=null)
      emit("heard",data.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS).get(0));
   else emit("error","No speech / لم أسمع شيئاً");
 }
 protected void onDestroy(){
   serialConnect(false);irisIO.shutdownNow();ears.enabled=false;ears.reset();gps.removeUpdates(this);if(hub!=null)hub.shutdown();
   if(alarm!=null)alarm.stop();voice.shutdown();if(web!=null){web.destroy();web=null;}super.onDestroy();
 }
}
