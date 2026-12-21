using System;
using System.Collections;
using UnityEngine;
using UnityEngine.Networking;

public static class KradanReader {
    [Serializable] public class Item {
        public string id, owner, priceUnits, revision, block;
    }
    public static IEnumerator Read(string origin, uint itemId, Action<Item> success, Action<string> failure) {
        using (var req = UnityWebRequest.Get(origin.TrimEnd('/') + "/v1/items/" + itemId)) {
            req.timeout = 15;
            yield return req.SendWebRequest();
            if (req.result != UnityWebRequest.Result.Success) {
                failure(req.error);
                yield break;
            }
            Item item = null;
            try { item = JsonUtility.FromJson<Item>(req.downloadHandler.text); }
            catch (ArgumentException) { }
            if (item == null || item.id != itemId.ToString() || string.IsNullOrEmpty(item.owner))
                failure("Unexpected item response");
            else success(item);
        }
    }
}
