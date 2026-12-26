package org.nour.app;

import android.app.*;
import android.content.Intent;
import android.media.*;
import com.google.firebase.messaging.*;
import java.util.Map;

public class Alerts extends FirebaseMessagingService {
 public static void register(Main screen){
    FirebaseMessaging.getInstance().getToken()
      .addOnSuccessListener(token->screen.emit("push",token))
      .addOnFailureListener(e->screen.emit("error","Push registration failed / فشل تسجيل الإشعارات"));
 }
 @Override public void onMessageReceived(RemoteMessage message){
    Map<String,String> m=message.getData();
    if(!"emergency".equals(m.get("type"))||m.get("emergency_id")==null)return;
    NotificationManager manager=getSystemService(NotificationManager.class);
    int id=m.get("emergency_id").hashCode();
    if("cancelled".equals(m.get("kind"))){manager.cancel(id);return;}
    NotificationChannel channel=new NotificationChannel("sos","SOS",NotificationManager.IMPORTANCE_HIGH);
    channel.setSound(RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM),
      new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ALARM).build());
    channel.enableVibration(true); manager.createNotificationChannel(channel);
    PendingIntent launch=PendingIntent.getActivity(this,0,new Intent(this,Main.class)
      .setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP|Intent.FLAG_ACTIVITY_CLEAR_TOP),PendingIntent.FLAG_IMMUTABLE);
    manager.notify(id,new Notification.Builder(this,"sos").setCategory(Notification.CATEGORY_ALARM)
      .setVisibility(Notification.VISIBILITY_PRIVATE).setSmallIcon(android.R.drawable.ic_dialog_alert)
      .setContentTitle("fall".equals(m.get("event_type"))?"Possible fall • احتمال سقوط":"SOS • نجدة")
      .setContentText("Open Nour for details • افتح نور للتفاصيل")
      .setContentIntent(launch).setAutoCancel(true).build());
 }
}
