extends Node
signal item_ready(item: Dictionary)
signal read_failed(reason: String)

func read_item(origin: String, item_id: int) -> void:
    var http := HTTPRequest.new()
    add_child(http)
    http.timeout = 15.0
    var error := http.request(origin.trim_suffix("/") + "/v1/items/" + str(item_id))
    if error != OK:
        http.queue_free()
        read_failed.emit("Request failed to start")
        return
    var reply = await http.request_completed
    http.queue_free()
    if reply[0] != HTTPRequest.RESULT_SUCCESS or reply[1] != 200:
        read_failed.emit("Item unavailable (%s)" % reply[1])
        return
    var item = JSON.parse_string(reply[3].get_string_from_utf8())
    if typeof(item) != TYPE_DICTIONARY or item.get("id") != str(item_id) or not item.has("owner"):
        read_failed.emit("Unexpected item response")
        return
    item_ready.emit(item)
